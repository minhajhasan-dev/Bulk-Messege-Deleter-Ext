/* UI-facing run control: start (dry / live), abort, resume. Glues the store, the steps that
 * talk to the tab, and the engine. Only one run can be active at a time.
 */

import { sendToTab } from '../extension/shared/extensionApi';
import { pace } from '../logic/pacing';
import {
  createRun,
  matchHash,
  reduce,
  runCounts,
  verifiedKeys,
  type RunMode,
  type RunRecord,
} from '../logic/runMachine';
import { useAppStore, type Message, type RunState } from '../store/appStore';
import { runLoop, type EngineDeps } from './engine';
import { messengerTab, openConversationInTab } from './steps';
import { loadDeletedKeys } from './persistence';

/** One delete step: locate + up to five paced clicks + assertion. */
export const DELETE_TIMEOUT_MS = 60_000;

let stopRequested = false;
let active: Promise<RunRecord> | null = null;
/** Covers the gap between a click and the run becoming active, so a double click can't start two. */
let starting = false;

function log(level: 'info' | 'warn' | 'error', message: string): void {
  useAppStore.getState().addLog({ ts: Date.now(), level, message });
}

function uiState(r: RunRecord): RunState {
  if (r.state === 'running') return 'running';
  if (r.state === 'paused') return 'paused';
  if (r.state === 'error') return 'error';
  return 'done';
}

/** Hash of the current preview's match set. */
export function currentMatchHash(messages: Message[]): string {
  return matchHash(messages.map((m) => m.id));
}

/** True when a finished dry run verified exactly the current preview's match set. */
export function dryRunCoversPreview(): boolean {
  const { dryVerified, matchedMessages } = useAppStore.getState();
  return Boolean(
    dryVerified &&
      matchedMessages.length > 0 &&
      dryVerified.matchHash === currentMatchHash(matchedMessages),
  );
}

export function isRunActive(): boolean {
  return active !== null;
}

/** Persistence and the deletion log plug in here (see run/setup.ts). */
export type RunHooks = {
  persist: (r: RunRecord) => Promise<void>;
  onDeleted: EngineDeps['onDeleted'];
};

let hooks: RunHooks = {
  persist: async () => {},
  onDeleted: async () => {},
};

export function setRunHooks(h: RunHooks): void {
  hooks = h;
}

function deps(): EngineDeps {
  return {
    getTab: messengerTab,
    openConversation: (tabId, c) =>
      openConversationInTab(
        tabId,
        { id: c.threadId, name: c.name, href: c.href },
        useAppStore.getState().debug,
      ),
    deleteMessage: (tabId, mode, target) =>
      sendToTab(
        tabId,
        { type: 'deleteMessage', debug: useAppStore.getState().debug, mode, target },
        { timeoutMs: DELETE_TIMEOUT_MS },
      ),
    pace: () => pace(() => stopRequested),
    commit: async (r) => {
      const c = runCounts(r);
      useAppStore.setState({
        run: r,
        runState: uiState(r),
        progress: {
          processed: c.total - c.pending - c.inflight,
          deleted: r.mode === 'live' ? c.deleted : c.verified,
          total: c.total,
        },
      });
      await hooks.persist(r);
    },
    onDeleted: (r, conv, t) => hooks.onDeleted(r, conv, t),
    now: Date.now,
  };
}

function summarize(r: RunRecord): void {
  const c = runCounts(r);
  const what = r.mode === 'live' ? `${c.deleted} deleted` : `${c.verified} verified`;
  const tail = `${what}, ${c.skipped} skipped, ${c.failed} failed, ${c.pending + c.inflight} left`;
  if (r.state === 'paused') log('warn', `Paused (${r.pauseReason}): ${tail}.`);
  else if (r.state === 'done')
    log('info', `${r.mode === 'dry' ? 'Dry run' : 'Run'} finished: ${tail}.`);
  else if (r.state === 'error') log('error', `Run stopped: ${r.error ?? 'unknown error'}.`);
}

async function drive(record: RunRecord): Promise<void> {
  stopRequested = false;
  const d = deps();
  await d.commit(record);
  active = runLoop(record, d, () => stopRequested);
  let final: RunRecord;
  try {
    final = await active;
  } finally {
    active = null;
  }
  if (final.mode === 'live' && final.state === 'done') {
    // These messages are gone: never offer "Delete" for the same verification again.
    useAppStore.getState().setDryVerified(null);
  }
  if (final.mode === 'dry' && final.state === 'done') {
    const { matchedMessages } = useAppStore.getState();
    useAppStore.getState().setDryVerified({
      matchHash: currentMatchHash(matchedMessages),
      keys: verifiedKeys(final),
    });
  }
  summarize(final);
}

async function beginRun(mode: RunMode): Promise<void> {
  const st = useAppStore.getState();
  if (!st.selectedPerson || st.matchedMessages.length === 0) return;
  // The results on screen must come from the chat the run is for.
  if (st.previewThreadId !== st.selectedPerson.id) return;
  // Never target what an earlier run already deleted (resume-after-abort safety).
  const skipKeys = await loadDeletedKeys(st.selectedPerson.id);
  let messages = st.matchedMessages;
  if (mode === 'live') {
    if (!dryRunCoversPreview() || !st.dryVerified) {
      log('warn', 'Run a dry run on this exact preview first.');
      return;
    }
    const ok = new Set(st.dryVerified.keys);
    messages = messages.filter((m) => ok.has(m.id));
  }
  const record = createRun({
    runId: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    mode,
    filters: st.filters,
    batchCap: st.batchCap,
    conversation: {
      threadId: st.selectedPerson.id,
      name: st.selectedPerson.name,
      href: st.selectedPerson.href,
    },
    messages,
    skipKeys,
    now: Date.now(),
  });
  if (runCounts(record).total === 0) {
    log('info', 'Nothing to do: no matching messages left.');
    return;
  }
  if (mode === 'dry') st.setDryVerified(null);
  log(
    'info',
    `${mode === 'dry' ? 'Dry run' : 'Run'} started: ${runCounts(record).total} messages.`,
  );
  await drive(record);
}

/**
 * Start a run over the current preview. Live runs require a dry run that verified this exact
 * match set, and only act on the messages that dry run verified.
 */
export async function startRun(mode: RunMode): Promise<void> {
  if (starting || active) return;
  starting = true;
  try {
    await beginRun(mode);
  } finally {
    starting = false;
  }
}

/** Stop after the current action. The in-flight step is told to back out at its next action. */
export async function abortRun(): Promise<void> {
  stopRequested = true;
  const tab = await messengerTab();
  if (tab.ok) await sendToTab(tab.tabId, { type: 'abort' }, { timeoutMs: 5000 });
}

/** Continue a paused run (after abort, batch cap, block, or interruption). */
export async function resumeRun(): Promise<void> {
  const { run } = useAppStore.getState();
  if (active || !run || run.state !== 'paused') return;
  log('info', 'Resumed.');
  await drive(reduce(run, { type: 'resume' }, Date.now()));
}
