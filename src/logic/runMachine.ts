/* Run state machine — pure. The side panel owns the run (never the service worker); every
 * transition goes through reduce(), and the engine persists the result after each one.
 *
 *  running ──abort──────────────► paused(user)
 *  running ──batch cap reached──► paused(cap)        paused ──resume──► running
 *  running ──rate-limit dialog──► paused(blocked)
 *  running ──3 conversations fail in a row──► paused(circuit)
 *  running ──tab hidden / gone / panel closed──► paused(interrupted)
 *  running ──no work left──► done                    any ──fatal──► error
 */

import { hash64 } from '../content/parse';
import type { Filters, Message } from '../store/appStore';

export type RunMode = 'dry' | 'live';
export type PauseReason = 'user' | 'cap' | 'blocked' | 'circuit' | 'interrupted';
export type TargetState = 'pending' | 'inflight' | 'deleted' | 'verified' | 'skipped' | 'failed';

export type RunTarget = {
  key: string;
  timestamp: number;
  timestampLabel: string;
  position: number;
  text: string;
  hasAttachment: boolean;
  state: TargetState;
  attempts: number;
  reason?: string;
};

export type RunConversation = {
  threadId: string;
  name: string;
  href?: string;
  status: 'pending' | 'active' | 'done' | 'failed';
  error?: string;
  targets: RunTarget[];
};

export type RunRecord = {
  version: 1;
  runId: string;
  mode: RunMode;
  createdAt: number;
  updatedAt: number;
  filters: Filters;
  /** Hash of the target keys this run was created from (the previewed match set). */
  matchHash: string;
  batchCap: number;
  /** Deletions (live) or verifications (dry) since the run started or last resumed from a cap. */
  segmentCount: number;
  state: 'running' | 'paused' | 'done' | 'error';
  pauseReason: PauseReason | null;
  error: string | null;
  consecutiveFailures: number;
  conversations: RunConversation[];
};

export const MAX_CONSECUTIVE_CONVERSATION_FAILURES = 3;
export const DEFAULT_BATCH_CAP = 25;
export const MIN_BATCH_CAP = 1;
export const MAX_BATCH_CAP = 200;

export function clampBatchCap(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_BATCH_CAP;
  return Math.min(MAX_BATCH_CAP, Math.max(MIN_BATCH_CAP, Math.round(n)));
}

/** Order-independent hash of a set of message keys. */
export function matchHash(keys: string[]): string {
  return hash64([...keys].sort().join(','));
}

/** Newest first; within a group, last row first. Deleting in this order never moves a target. */
export function newestFirst<T extends { timestamp: number | null; position?: number }>(
  a: T,
  b: T,
): number {
  return (b.timestamp ?? 0) - (a.timestamp ?? 0) || (b.position ?? 0) - (a.position ?? 0);
}

export function createRun(input: {
  runId: string;
  mode: RunMode;
  filters: Filters;
  batchCap: number;
  conversation: { threadId: string; name: string; href?: string };
  messages: Message[];
  /** Keys already deleted by earlier runs: never targeted again. */
  skipKeys?: ReadonlySet<string>;
  now: number;
}): RunRecord {
  const targets: RunTarget[] = input.messages
    .filter(
      (m): m is Message & { timestamp: number } =>
        m.timestamp !== null &&
        m.author === 'me' &&
        !m.unsent &&
        // Never take a message that was read from a different chat.
        (m.threadId === undefined || m.threadId === input.conversation.threadId) &&
        !input.skipKeys?.has(m.id),
    )
    .sort(newestFirst)
    .map((m) => ({
      key: m.id,
      timestamp: m.timestamp,
      timestampLabel: m.timestampLabel ?? '',
      position: m.position ?? 0,
      text: m.text ?? '',
      hasAttachment: Boolean(m.hasAttachment),
      state: 'pending',
      attempts: 0,
    }));
  return {
    version: 1,
    runId: input.runId,
    mode: input.mode,
    createdAt: input.now,
    updatedAt: input.now,
    filters: input.filters,
    matchHash: matchHash(targets.map((t) => t.key)),
    batchCap: clampBatchCap(input.batchCap),
    segmentCount: 0,
    state: 'running',
    pauseReason: null,
    error: null,
    consecutiveFailures: 0,
    conversations: [{ ...input.conversation, status: 'pending', targets }],
  };
}

export type RunEvent =
  | { type: 'conversationStart'; threadId: string }
  | { type: 'conversationDone'; threadId: string }
  | { type: 'conversationFailed'; threadId: string; error: string }
  | { type: 'inflight'; threadId: string; key: string }
  /** The step did not act (abort, interruption): put the target back as it was. */
  | { type: 'release'; threadId: string; key: string }
  /** The step failed once; count the attempt and leave it pending for one retry. */
  | { type: 'retry'; threadId: string; key: string; reason: string }
  | {
      type: 'result';
      threadId: string;
      key: string;
      state: 'deleted' | 'verified' | 'skipped' | 'failed';
      reason?: string;
    }
  | { type: 'pause'; reason: PauseReason }
  | { type: 'resume' }
  | { type: 'finish' }
  | { type: 'fail'; error: string };

function mapTarget(
  r: RunRecord,
  threadId: string,
  key: string,
  fn: (t: RunTarget) => RunTarget,
): RunConversation[] {
  return r.conversations.map((c) =>
    c.threadId !== threadId
      ? c
      : { ...c, targets: c.targets.map((t) => (t.key === key ? fn(t) : t)) },
  );
}

function mapConversation(
  r: RunRecord,
  threadId: string,
  fn: (c: RunConversation) => RunConversation,
): RunConversation[] {
  return r.conversations.map((c) => (c.threadId === threadId ? fn(c) : c));
}

export function reduce(r: RunRecord, e: RunEvent, now: number): RunRecord {
  const base = { ...r, updatedAt: now };
  switch (e.type) {
    case 'conversationStart':
      return {
        ...base,
        conversations: mapConversation(r, e.threadId, (c) => ({ ...c, status: 'active' })),
      };
    case 'conversationDone':
      return {
        ...base,
        consecutiveFailures: 0,
        conversations: mapConversation(r, e.threadId, (c) => ({ ...c, status: 'done' })),
      };
    case 'conversationFailed': {
      const consecutiveFailures = r.consecutiveFailures + 1;
      const next: RunRecord = {
        ...base,
        consecutiveFailures,
        conversations: mapConversation(r, e.threadId, (c) => ({
          ...c,
          status: 'failed',
          error: e.error,
        })),
      };
      return consecutiveFailures >= MAX_CONSECUTIVE_CONVERSATION_FAILURES
        ? { ...next, state: 'paused', pauseReason: 'circuit' }
        : next;
    }
    case 'inflight':
      return {
        ...base,
        conversations: mapTarget(r, e.threadId, e.key, (t) => ({ ...t, state: 'inflight' })),
      };
    case 'release':
      return {
        ...base,
        conversations: mapTarget(r, e.threadId, e.key, (t) => ({ ...t, state: 'pending' })),
      };
    case 'retry':
      return {
        ...base,
        conversations: mapTarget(r, e.threadId, e.key, (t) => ({
          ...t,
          state: 'pending',
          attempts: t.attempts + 1,
          reason: e.reason,
        })),
      };
    case 'result': {
      const counts = e.state === 'deleted' || e.state === 'verified';
      return {
        ...base,
        segmentCount: r.segmentCount + (counts ? 1 : 0),
        conversations: mapTarget(r, e.threadId, e.key, (t) => ({
          ...t,
          state: e.state,
          attempts: t.attempts + 1,
          reason: e.reason,
        })),
      };
    }
    case 'pause':
      return r.state === 'running' ? { ...base, state: 'paused', pauseReason: e.reason } : r;
    case 'resume':
      if (r.state !== 'paused') return r;
      return {
        ...base,
        state: 'running',
        pauseReason: null,
        segmentCount: r.pauseReason === 'cap' ? 0 : r.segmentCount,
        consecutiveFailures: r.pauseReason === 'circuit' ? 0 : r.consecutiveFailures,
      };
    case 'finish':
      return { ...base, state: 'done', pauseReason: null };
    case 'fail':
      return { ...base, state: 'error', error: e.error };
    default:
      return r;
  }
}

export type Work =
  | { kind: 'open'; conversation: RunConversation }
  | { kind: 'target'; conversation: RunConversation; target: RunTarget }
  | { kind: 'close'; conversation: RunConversation };

/** What to do next, or null when the run has nothing left. */
export function nextWork(r: RunRecord): Work | null {
  const conversation = r.conversations.find((c) => c.status === 'pending' || c.status === 'active');
  if (!conversation) return null;
  if (conversation.status === 'pending') return { kind: 'open', conversation };
  const target = conversation.targets.find((t) => t.state === 'pending' || t.state === 'inflight');
  return target ? { kind: 'target', conversation, target } : { kind: 'close', conversation };
}

export type RunCounts = Record<TargetState, number> & { total: number };

export function runCounts(r: RunRecord): RunCounts {
  const c: RunCounts = {
    pending: 0,
    inflight: 0,
    deleted: 0,
    verified: 0,
    skipped: 0,
    failed: 0,
    total: 0,
  };
  r.conversations.forEach((conv) =>
    conv.targets.forEach((t) => {
      c[t.state] += 1;
      c.total += 1;
    }),
  );
  return c;
}

/** Keys a completed dry run verified: the only keys a live run may act on. */
export function verifiedKeys(r: RunRecord): string[] {
  return r.conversations.flatMap((c) =>
    c.targets.filter((t) => t.state === 'verified').map((t) => t.key),
  );
}
