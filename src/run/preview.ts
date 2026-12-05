/* "Find my messages": scan the open chat and build the exact match set. */

import { sendToTab } from '../extension/shared/extensionApi';
import type { StepError } from '../extension/shared/protocol';
import { applyFilters, filterStartTs, histogramByDate } from '../logic/filters';
import { newestFirst } from '../logic/runMachine';
import { useAppStore } from '../store/appStore';
import { isRunActive } from './controller';
import { loadDeletedKeys, saveRun } from './persistence';
import { messengerTab, scanConversation, toMessage } from './steps';

/** Turn a step failure into one instruction the user can act on. */
export function friendlyError(error: StepError, detail: string): string {
  switch (error) {
    case 'not-logged-in':
      return 'Log in to Messenger in this tab first.';
    case 'pane-not-found':
    case 'target-not-found':
      return 'Couldn’t open this chat. Open it in Messenger yourself, then try again. If it keeps failing, use “Having trouble?” on the chat list.';
    case 'tab-hidden':
      return 'Keep the Messenger tab visible while the extension works, then try again.';
    case 'blocked':
      return 'Messenger is showing a warning (too many actions or a security check). Wait a while before trying again.';
    case 'timeout':
      return 'This took too long. Try a shorter date range.';
    case 'aborted':
      return 'Stopped.';
    default:
      return detail;
  }
}

/** Each search gets a number; stopping or starting another makes older ones irrelevant. */
let generation = 0;

export async function findMessages(): Promise<void> {
  const st = useAppStore.getState();
  const person = st.selectedPerson;
  if (!person || st.runState === 'previewing' || isRunActive()) return;

  generation += 1;
  const mine = generation;
  const cancelled = () => mine !== generation;

  useAppStore.setState({ runState: 'previewing', previewError: null, previewThreadId: person.id });
  try {
    const tab = await messengerTab();
    if (cancelled()) return;
    if (!tab.ok) {
      useAppStore.setState({ previewError: tab.detail });
      return;
    }
    const res = await scanConversation(
      tab.tabId,
      person,
      filterStartTs(st.filters),
      st.debug,
      cancelled,
    );
    if (st.debug) {
      // eslint-disable-next-line no-console
      console.log('[BMD] getMessages', res);
    }
    if (cancelled()) return;
    if (!res.ok) {
      if (res.error !== 'aborted') {
        useAppStore.setState({ previewError: friendlyError(res.error, res.detail) });
      }
      return;
    }

    const all = res.data.messages.map(toMessage);
    const deleted = await loadDeletedKeys(person.id);
    const matched = applyFilters(all, st.filters);
    const fresh = matched.filter((m) => !deleted.has(m.id)).sort(newestFirst);
    if (cancelled()) return;

    // A new search starts a new review: forget the last finished run's per-message results.
    const { run } = useAppStore.getState();
    if (run && run.state !== 'paused' && run.state !== 'running') {
      useAppStore.setState({ run: null });
      await saveRun(null);
    }
    useAppStore.setState({
      scan: {
        threadId: res.data.threadId,
        scanned: all.length,
        mine: all.filter((m) => m.author === 'me' && !m.unsent).length,
        unknown: all.filter((m) => m.author === 'unknown' && !m.unsent).length,
        complete: res.data.complete,
        oldestTs: res.data.oldestTs,
        alreadyDeleted: matched.length - fresh.length,
      },
      matchedMessages: fresh,
      previewStats: {
        count: fresh.length,
        histogram: histogramByDate(fresh),
        samples: fresh.slice(0, 10),
      },
      previewThreadId: person.id,
      dryVerified: null,
      progress: { processed: 0, deleted: 0, total: fresh.length },
    });
  } finally {
    if (!cancelled()) useAppStore.setState({ runState: 'idle' });
  }
}

/** Stop a search in progress and tell the page to stop scrolling. */
export async function stopFinding(): Promise<void> {
  if (useAppStore.getState().runState !== 'previewing') return;
  generation += 1;
  useAppStore.setState({ runState: 'idle' });
  const tab = await messengerTab();
  if (tab.ok) await sendToTab(tab.tabId, { type: 'abort' }, { timeoutMs: 5000 });
}

/** Forget the current search (and a finished run's results), e.g. when filters change. */
export function clearPreview(): void {
  const { run } = useAppStore.getState();
  const finished = run !== null && run.state !== 'running' && run.state !== 'paused';
  useAppStore.setState({
    matchedMessages: [],
    previewStats: null,
    previewThreadId: null,
    scan: null,
    previewError: null,
    dryVerified: null,
    ...(finished ? { run: null, runState: 'idle' as const } : {}),
  });
  if (finished) saveRun(null);
}
