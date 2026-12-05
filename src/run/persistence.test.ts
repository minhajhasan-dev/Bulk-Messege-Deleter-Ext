import { beforeEach, describe, it, expect } from 'vitest';
import { storageSet } from '../extension/shared/extensionApi';
import { createRun } from '../logic/runMachine';
import {
  RUN_KEY,
  addDeletedKey,
  appendLog,
  clearLog,
  isRunRecord,
  loadDeletedKeys,
  loadLog,
  loadRun,
  saveRun,
} from './persistence';

const run = () =>
  createRun({
    runId: 'r1',
    mode: 'live',
    filters: {},
    batchCap: 5,
    conversation: { threadId: 't1', name: 'Alice' },
    messages: [{ id: 'k1', author: 'me', text: 'x', timestamp: 10, position: 0 }],
    now: 1,
  });

// Outside the extension, storage falls back to localStorage (as in dev).
beforeEach(() => localStorage.clear());

describe('persistence', () => {
  it('round-trips a run; a run left "running" comes back paused(interrupted)', async () => {
    await saveRun(run());
    const back = await loadRun(99);
    expect(back).toMatchObject({ runId: 'r1', state: 'paused', pauseReason: 'interrupted' });
    // and that paused state was written back
    expect(await loadRun(100)).toMatchObject({ state: 'paused', updatedAt: 99 });
  });

  it('keeps a paused or finished run as it is', async () => {
    await saveRun({ ...run(), state: 'done' });
    expect((await loadRun())?.state).toBe('done');
  });

  it('treats malformed stored data as absent', async () => {
    await storageSet(RUN_KEY, { version: 1, runId: 'x' });
    expect(await loadRun()).toBeNull();
    await storageSet(RUN_KEY, 'garbage');
    expect(await loadRun()).toBeNull();
    expect(isRunRecord({ ...run(), conversations: [{ threadId: 't', targets: [{}] }] })).toBe(
      false,
    );
    expect(isRunRecord(run())).toBe(true);
  });

  it('appends, loads and clears the deletion log', async () => {
    const row = {
      runId: 'r1',
      deletedAt: 1,
      threadId: 't1',
      conversation: 'Alice',
      key: 'k1',
      messageTimestamp: 10,
      hasAttachment: false,
      text: 'x',
    };
    expect(await appendLog(row)).toBe(1);
    expect(await appendLog({ ...row, key: 'k2' })).toBe(2);
    expect((await loadLog()).map((r) => r.key)).toEqual(['k1', 'k2']);
    await clearLog();
    expect(await loadLog()).toEqual([]);
  });

  it('remembers deleted keys per conversation', async () => {
    await addDeletedKey('t1', 'a');
    await addDeletedKey('t1', 'a');
    await addDeletedKey('t1', 'b');
    await addDeletedKey('t2', 'c');
    expect([...(await loadDeletedKeys('t1'))]).toEqual(['a', 'b']);
    expect([...(await loadDeletedKeys('t2'))]).toEqual(['c']);
    expect((await loadDeletedKeys('none')).size).toBe(0);
  });
});
