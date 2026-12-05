/* The definition-of-done loop, end to end through the real controller, engine, store and
 * storage. Only the Messenger tab is faked: steps.ts (tab lookup / opening) and sendToTab. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContentRequest } from '../extension/shared/protocol';
import { useAppStore, type Message } from '../store/appStore';

const content = vi.hoisted(() => ({
  calls: [] as string[],
  notOwn: new Set<string>(),
}));

vi.mock('./steps', () => ({
  messengerTab: async () => ({ ok: true, tabId: 1 }),
  openConversationInTab: async () => ({ ok: true, data: { threadId: 't1' }, misses: [] }),
}));
vi.mock('../logic/pacing', () => ({ pace: async () => true }));
vi.mock('../extension/shared/extensionApi', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../extension/shared/extensionApi')>();
  return {
    ...orig,
    sendToTab: async (_tab: number, req: ContentRequest) => {
      if (req.type !== 'deleteMessage') return { ok: true, data: {}, misses: [] };
      content.calls.push(`${req.mode}:${req.target.key}`);
      if (content.notOwn.has(req.target.key)) {
        return { ok: false, error: 'not-own', detail: 'not yours', misses: [] };
      }
      return {
        ok: true,
        data: {
          key: req.target.key,
          mode: req.mode,
          result: req.mode === 'dry' ? 'verified' : 'deleted',
          before: 1,
          after: 0,
        },
        misses: [],
      };
    },
  };
});

// Imported after the mocks.
const { startRun, resumeRun, dryRunCoversPreview } = await import('./controller');
const { default: initRunPersistence } = await import('./setup');
const { loadDeletedKeys, loadLog } = await import('./persistence');

const m = (id: string, ts: number): Message => ({
  id,
  author: 'me',
  text: `text ${id}`,
  timestamp: ts,
  timestampLabel: 'x',
  position: 0,
});
const preview = [m('a', 300), m('b', 200), m('c', 100)];

beforeEach(async () => {
  localStorage.clear();
  content.calls.length = 0;
  content.notOwn = new Set(['b']);
  useAppStore.setState({
    selectedPerson: { id: 't1', name: 'Alice', href: 'https://x/t/t1' },
    matchedMessages: preview,
    previewThreadId: 't1',
    filters: { keyword: 'text' },
    batchCap: 25,
    run: null,
    dryVerified: null,
    logs: [],
    logCount: 0,
  });
  await initRunPersistence();
});

describe('run controller (definition of done)', () => {
  it('refuses a live run before a dry run', async () => {
    await startRun('live');
    expect(content.calls).toEqual([]);
    expect(useAppStore.getState().logs.slice(-1)[0]?.message).toMatch(/dry run/i);
  });

  it('dry run → live run deletes only verified messages, logs each, and a re-run skips them', async () => {
    await startRun('dry');
    expect(content.calls).toEqual(['dry:a', 'dry:b', 'dry:c']);
    expect(useAppStore.getState().dryVerified?.keys).toEqual(['a', 'c']);
    expect(dryRunCoversPreview()).toBe(true);

    content.calls.length = 0;
    await startRun('live');
    expect(content.calls).toEqual(['live:a', 'live:c']); // b was never verified
    expect(useAppStore.getState().run?.state).toBe('done');
    expect((await loadLog()).map((r) => r.key)).toEqual(['a', 'c']);
    expect(useAppStore.getState().logCount).toBe(2);
    expect([...(await loadDeletedKeys('t1'))].sort()).toEqual(['a', 'c']);

    // Re-running on the same preview skips what was already deleted.
    content.calls.length = 0;
    content.notOwn = new Set();
    await startRun('dry');
    expect(content.calls).toEqual(['dry:b']);
  });

  it('a changed preview invalidates the dry run', async () => {
    await startRun('dry');
    expect(dryRunCoversPreview()).toBe(true);
    useAppStore.setState({ matchedMessages: [preview[0]] });
    expect(dryRunCoversPreview()).toBe(false);
    content.calls.length = 0;
    await startRun('live');
    expect(content.calls).toEqual([]);
  });

  it('pauses at the batch cap and continues on resume', async () => {
    content.notOwn = new Set();
    await startRun('dry');
    useAppStore.setState({ batchCap: 1 });
    content.calls.length = 0;
    await startRun('live');
    expect(content.calls).toEqual(['live:a']);
    expect(useAppStore.getState().run).toMatchObject({ state: 'paused', pauseReason: 'cap' });
    await resumeRun();
    expect(content.calls).toEqual(['live:a', 'live:b']);
    await resumeRun();
    await resumeRun();
    expect(content.calls).toEqual(['live:a', 'live:b', 'live:c']);
    expect(useAppStore.getState().run?.state).toBe('done');
  });
});
