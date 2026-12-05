/* Wires persistence and the deletion log into the run controller, and restores the last run
 * when the side panel opens. Called once from App.
 */

import { histogramByDate } from '../logic/filters';
import { runCounts, type RunRecord } from '../logic/runMachine';
import { useAppStore } from '../store/appStore';
import { setRunHooks } from './controller';
import { addDeletedKey, appendLog, loadLog, loadRun, saveRun } from './persistence';

let initialised = false;

/** Rebuild the on-screen list from a paused run, so it can be reviewed and continued. */
function previewFromRun(run: RunRecord) {
  const conv = run.conversations[0];
  if (!conv) return {};
  const messages = conv.targets.map((t) => ({
    id: t.key,
    threadId: conv.threadId,
    author: 'me' as const,
    text: t.text,
    hasAttachment: t.hasAttachment,
    timestamp: t.timestamp,
    timestampLabel: t.timestampLabel,
    position: t.position,
  }));
  return {
    filters: run.filters,
    matchedMessages: messages,
    previewThreadId: conv.threadId,
    previewStats: {
      count: messages.length,
      histogram: histogramByDate(messages),
      samples: messages.slice(0, 10),
    },
  };
}

export default async function initRunPersistence(): Promise<void> {
  if (initialised) return;
  initialised = true;

  setRunHooks({
    persist: saveRun,
    onDeleted: async (r, conv, t) => {
      const count = await appendLog({
        runId: r.runId,
        deletedAt: Date.now(),
        threadId: conv.threadId,
        conversation: conv.name,
        key: t.key,
        messageTimestamp: t.timestamp,
        hasAttachment: t.hasAttachment,
        text: t.text,
        note: t.reason,
      });
      await addDeletedKey(conv.threadId, t.key);
      useAppStore.setState({ logCount: count });
    },
  });

  const [run, log] = await Promise.all([loadRun(), loadLog()]);
  useAppStore.setState({ logCount: log.length });
  if (run) {
    const c = runCounts(run);
    useAppStore.setState({
      ...(run.state === 'paused' ? previewFromRun(run) : {}),
      run,
      runState: run.state === 'paused' ? 'paused' : 'idle',
      progress: {
        processed: c.total - c.pending - c.inflight,
        deleted: run.mode === 'live' ? c.deleted : c.verified,
        total: c.total,
      },
    });
  }
}
