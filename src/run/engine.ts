/* The run loop. Lives in the side panel. All I/O is injected (EngineDeps) so the loop can be
 * tested without a browser; the state itself only changes through runMachine.reduce().
 *
 * Failure model (see docs/PLAN.md §7):
 *  - not-own / not found        → target skipped, never retried
 *  - assert-failed, menu missing, timeout, unexpected → retry once; second failure → target
 *    failed AND conversation failed; continue with the next conversation
 *  - 3 conversations failed in a row → paused(circuit)
 *  - rate-limit dialog → paused(blocked); hidden/unreachable tab → paused(interrupted)
 *  - abort → the target is released and the run pauses(user); resumable
 */

import type {
  AdapterResult,
  DeleteOutcome,
  DeleteTarget,
  StepError,
} from '../extension/shared/protocol';
import {
  nextWork,
  reduce,
  type PauseReason,
  type RunConversation,
  type RunEvent,
  type RunRecord,
  type RunTarget,
} from '../logic/runMachine';

export type EngineDeps = {
  /** Active Messenger tab id, or a reason it isn't usable. */
  getTab: () => Promise<{ ok: true; tabId: number } | { ok: false; detail: string }>;
  openConversation: (
    tabId: number,
    conversation: RunConversation,
  ) => Promise<AdapterResult<{ threadId: string }>>;
  deleteMessage: (
    tabId: number,
    mode: 'dry' | 'live',
    target: DeleteTarget,
  ) => Promise<AdapterResult<DeleteOutcome>>;
  /** Randomized 400–1200 ms pause between steps; false if a stop was requested meanwhile. */
  pace: () => Promise<boolean>;
  /** Persist and publish the new record. Called after every transition. */
  commit: (r: RunRecord) => Promise<void>;
  /** Called once per confirmed live deletion (CSV log). */
  onDeleted: (r: RunRecord, conversation: RunConversation, target: RunTarget) => Promise<void>;
  now: () => number;
};

const PAUSE_ON: Partial<Record<StepError, PauseReason>> = {
  aborted: 'user',
  blocked: 'blocked',
  'tab-hidden': 'interrupted',
  'no-tab': 'interrupted',
  unreachable: 'interrupted',
  'not-messenger': 'interrupted',
  'not-logged-in': 'interrupted',
};

/** Errors worth one retry: the click sequence may simply have raced a re-render. */
const RETRYABLE: ReadonlySet<StepError> = new Set<StepError>([
  'assert-failed',
  'menu-not-found',
  'timeout',
  'unexpected',
  'pane-not-found',
]);

export function toDeleteTarget(threadId: string, t: RunTarget): DeleteTarget {
  return {
    threadId,
    key: t.key,
    timestamp: t.timestamp,
    position: t.position,
    text: t.text,
    hasAttachment: t.hasAttachment,
  };
}

/**
 * Drive `initial` (state 'running') until it pauses, finishes or errors. `stopRequested` is
 * polled between steps; the content script is aborted separately so an in-flight step stops at
 * its next action.
 */
/* eslint-disable no-await-in-loop -- steps are strictly sequential: one action at a time */
export async function runLoop(
  initial: RunRecord,
  deps: EngineDeps,
  stopRequested: () => boolean,
): Promise<RunRecord> {
  let r = initial;
  const apply = async (e: RunEvent) => {
    r = reduce(r, e, deps.now());
    await deps.commit(r);
  };

  if (r.state !== 'running') return r;
  const tab = await deps.getTab();
  if (!tab.ok) {
    await apply({ type: 'pause', reason: 'interrupted' });
    return r;
  }

  for (;;) {
    if (r.state !== 'running') return r;
    if (stopRequested()) {
      await apply({ type: 'pause', reason: 'user' });
      return r;
    }
    const work = nextWork(r);
    if (!work) {
      await apply({ type: 'finish' });
      return r;
    }
    const { threadId } = work.conversation;

    if (work.kind === 'open') {
      const res = await deps.openConversation(tab.tabId, work.conversation);
      if (res.ok) {
        await apply({ type: 'conversationStart', threadId });
      } else if (PAUSE_ON[res.error]) {
        await apply({ type: 'pause', reason: PAUSE_ON[res.error] as PauseReason });
      } else {
        await apply({ type: 'conversationFailed', threadId, error: res.detail });
      }
    } else if (work.kind === 'close') {
      await apply({ type: 'conversationDone', threadId });
    } else {
      // The cap paces real deletions; a dry run changes nothing, so it runs straight through.
      if (r.mode === 'live' && r.segmentCount >= r.batchCap) {
        await apply({ type: 'pause', reason: 'cap' });
        return r;
      }
      const { target } = work;
      const { key } = target;
      // Write-ahead: if the panel dies during the click, resume re-checks this target.
      await apply({ type: 'inflight', threadId, key });
      const res = await deps.deleteMessage(tab.tabId, r.mode, toDeleteTarget(threadId, target));

      if (res.ok) {
        const { result } = res.data;
        if (result === 'deleted' || (result === 'gone' && r.mode === 'live')) {
          await apply({
            type: 'result',
            threadId,
            key,
            state: 'deleted',
            reason: result === 'gone' ? 'already unsent' : undefined,
          });
          const conv = r.conversations.find((c) => c.threadId === threadId);
          const done = conv?.targets.find((t) => t.key === key);
          if (conv && done) await deps.onDeleted(r, conv, done);
        } else if (result === 'verified') {
          await apply({ type: 'result', threadId, key, state: 'verified' });
        } else {
          await apply({
            type: 'result',
            threadId,
            key,
            state: 'skipped',
            reason: 'already unsent',
          });
        }
      } else if (PAUSE_ON[res.error]) {
        await apply({ type: 'release', threadId, key });
        await apply({ type: 'pause', reason: PAUSE_ON[res.error] as PauseReason });
        return r;
      } else if (res.error === 'not-own') {
        await apply({ type: 'result', threadId, key, state: 'skipped', reason: res.detail });
      } else if (res.error === 'target-not-found') {
        // After an attempt that may have clicked confirm, "not found" can't be told apart from
        // "deleted": record it as failed (unconfirmed) rather than guessing either way.
        const state = target.attempts > 0 ? 'failed' : 'skipped';
        const reason = target.attempts > 0 ? `unconfirmed: ${res.detail}` : res.detail;
        await apply({ type: 'result', threadId, key, state, reason });
      } else if (RETRYABLE.has(res.error) && target.attempts === 0) {
        await apply({ type: 'retry', threadId, key, reason: res.detail });
      } else {
        await apply({ type: 'result', threadId, key, state: 'failed', reason: res.detail });
        await apply({ type: 'conversationFailed', threadId, error: res.detail });
      }
    }

    if (r.state === 'running' && !(await deps.pace())) {
      await apply({ type: 'pause', reason: 'user' });
      return r;
    }
  }
}
/* eslint-enable no-await-in-loop */
