import { describe, it, expect } from 'vitest';
import { runLoop, type EngineDeps } from './engine';
import { createRun, runCounts, type RunMode, type RunRecord } from '../logic/runMachine';
import type { AdapterResult, DeleteOutcome, StepError } from '../extension/shared/protocol';
import type { Message } from '../store/appStore';

type Reply = 'deleted' | 'verified' | 'gone' | StepError;

const msgs = (n: number): Message[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `k${i}`,
    author: 'me',
    text: `m${i}`,
    timestamp: 1000 - i,
    timestampLabel: 'x',
    position: 0,
  }));

function record(n: number, mode: RunMode = 'live', batchCap = 25): RunRecord {
  return createRun({
    runId: 'r',
    mode,
    filters: {},
    batchCap,
    conversation: { threadId: 't1', name: 'Alice', href: 'https://x/t/1' },
    messages: msgs(n),
    now: 0,
  });
}

/** Fake deps: `script` gives the reply per key, one entry per attempt (last one repeats). */
function fakes(
  script: Record<string, Reply[]> = {},
  opts: { open?: StepError; tab?: boolean } = {},
) {
  const calls: string[] = [];
  const deleted: string[] = [];
  const commits: RunRecord[] = [];
  const attempts: Record<string, number> = {};
  let stop = false;
  const deps: EngineDeps = {
    getTab: async () =>
      opts.tab === false ? { ok: false, detail: 'no tab' } : { ok: true, tabId: 7 },
    openConversation: async () =>
      opts.open
        ? { ok: false, error: opts.open, detail: opts.open, misses: [] }
        : { ok: true, data: { threadId: 't1' }, misses: [] },
    deleteMessage: async (_tab, mode, target): Promise<AdapterResult<DeleteOutcome>> => {
      calls.push(`${mode}:${target.key}`);
      const n = attempts[target.key] ?? 0;
      attempts[target.key] = n + 1;
      const list = script[target.key] ?? [mode === 'dry' ? 'verified' : 'deleted'];
      const reply = list[Math.min(n, list.length - 1)];
      if (reply === 'deleted' || reply === 'verified' || reply === 'gone') {
        return {
          ok: true,
          data: { key: target.key, mode, result: reply, before: 1, after: 0 },
          misses: [],
        };
      }
      return { ok: false, error: reply, detail: reply, misses: [] };
    },
    pace: async () => !stop,
    commit: async (r) => {
      commits.push(r);
    },
    onDeleted: async (_r, _c, t) => {
      deleted.push(t.key);
    },
    now: () => 1,
  };
  return {
    deps,
    calls,
    deleted,
    commits,
    requestStop: () => {
      stop = true;
    },
    isStopped: () => stop,
  };
}

const states = (r: RunRecord) => r.conversations[0].targets.map((t) => t.state);

describe('runLoop', () => {
  it('deletes every target newest first and finishes', async () => {
    const f = fakes();
    const r = await runLoop(record(3), f.deps, f.isStopped);
    expect(r.state).toBe('done');
    expect(f.calls).toEqual(['live:k0', 'live:k1', 'live:k2']);
    expect(f.deleted).toEqual(['k0', 'k1', 'k2']);
    expect(r.conversations[0].status).toBe('done');
  });

  it('writes the target as inflight before acting (write-ahead)', async () => {
    const f = fakes();
    await runLoop(record(1), f.deps, f.isStopped);
    const inflightCommit = f.commits.find((c) => states(c)[0] === 'inflight');
    expect(inflightCommit).toBeDefined();
  });

  it('pauses at the batch cap and can continue', async () => {
    const f = fakes();
    let r = await runLoop(record(5, 'live', 2), f.deps, f.isStopped);
    expect(r).toMatchObject({ state: 'paused', pauseReason: 'cap' });
    expect(runCounts(r).deleted).toBe(2);
    const { reduce } = await import('../logic/runMachine');
    r = await runLoop(reduce(r, { type: 'resume' }, 2), f.deps, f.isStopped);
    expect(runCounts(r).deleted).toBe(4);
    expect(r.pauseReason).toBe('cap');
  });

  it('abort from the content script releases the target and pauses', async () => {
    const f = fakes({ k1: ['aborted'] });
    const r = await runLoop(record(3), f.deps, f.isStopped);
    expect(r).toMatchObject({ state: 'paused', pauseReason: 'user' });
    expect(states(r)).toEqual(['deleted', 'pending', 'pending']);
  });

  it('a stop requested between steps pauses before the next action', async () => {
    const f = fakes();
    const deps = {
      ...f.deps,
      onDeleted: async () => {
        f.requestStop();
      },
    };
    const r = await runLoop(record(3), deps, f.isStopped);
    expect(r).toMatchObject({ state: 'paused', pauseReason: 'user' });
    expect(f.calls).toEqual(['live:k0']);
  });

  it('retries once, then succeeds', async () => {
    const f = fakes({ k0: ['assert-failed', 'deleted'] });
    const r = await runLoop(record(2), f.deps, f.isStopped);
    expect(f.calls).toEqual(['live:k0', 'live:k0', 'live:k1']);
    expect(states(r)).toEqual(['deleted', 'deleted']);
    expect(r.conversations[0].targets[0].attempts).toBe(2);
  });

  it('second failure marks the target and the conversation failed and moves on', async () => {
    const f = fakes({ k0: ['menu-not-found', 'assert-failed'] });
    const r = await runLoop(record(3), f.deps, f.isStopped);
    expect(f.calls).toEqual(['live:k0', 'live:k0']);
    expect(states(r)).toEqual(['failed', 'pending', 'pending']);
    expect(r.conversations[0].status).toBe('failed');
    expect(r.state).toBe('done');
  });

  it('never retries a message that is not clearly yours', async () => {
    const f = fakes({ k0: ['not-own'] });
    const r = await runLoop(record(2), f.deps, f.isStopped);
    expect(f.calls).toEqual(['live:k0', 'live:k1']);
    expect(states(r)).toEqual(['skipped', 'deleted']);
    expect(f.deleted).toEqual(['k1']);
  });

  it('not found is skipped first time, but unconfirmed (failed) after a retry', async () => {
    const f = fakes({ k0: ['target-not-found'], k1: ['assert-failed', 'target-not-found'] });
    const r = await runLoop(record(2), f.deps, f.isStopped);
    expect(states(r)).toEqual(['skipped', 'failed']);
    expect(r.conversations[0].targets[1].reason).toMatch(/^unconfirmed/);
  });

  it('a slot that already holds a placeholder counts as deleted in a live run', async () => {
    const f = fakes({ k0: ['gone'] });
    const r = await runLoop(record(1), f.deps, f.isStopped);
    expect(states(r)).toEqual(['deleted']);
    expect(f.deleted).toEqual(['k0']);
  });

  it('a dry run verifies, never logs deletions, and skips already-unsent slots', async () => {
    const f = fakes({ k1: ['gone'] });
    const r = await runLoop(record(2, 'dry'), f.deps, f.isStopped);
    expect(f.calls).toEqual(['dry:k0', 'dry:k1']);
    expect(states(r)).toEqual(['verified', 'skipped']);
    expect(f.deleted).toEqual([]);
  });

  it('pauses on a rate-limit dialog and on a hidden tab', async () => {
    const f1 = fakes({ k0: ['blocked'] });
    expect(await runLoop(record(1), f1.deps, f1.isStopped)).toMatchObject({
      state: 'paused',
      pauseReason: 'blocked',
    });
    const f2 = fakes({ k0: ['tab-hidden'] });
    const r2 = await runLoop(record(1), f2.deps, f2.isStopped);
    expect(r2).toMatchObject({ state: 'paused', pauseReason: 'interrupted' });
    expect(states(r2)).toEqual(['pending']);
  });

  it('pauses (interrupted) when there is no usable tab, without acting', async () => {
    const f = fakes({}, { tab: false });
    const r = await runLoop(record(1), f.deps, f.isStopped);
    expect(r).toMatchObject({ state: 'paused', pauseReason: 'interrupted' });
    expect(f.calls).toEqual([]);
  });

  it('a conversation that will not open is failed; a hidden tab pauses instead', async () => {
    const f = fakes({}, { open: 'pane-not-found' });
    const r = await runLoop(record(1), f.deps, f.isStopped);
    expect(r.conversations[0].status).toBe('failed');
    expect(r.state).toBe('done');
    const f2 = fakes({}, { open: 'tab-hidden' });
    const r2 = await runLoop(record(1), f2.deps, f2.isStopped);
    expect(r2).toMatchObject({ state: 'paused', pauseReason: 'interrupted' });
  });

  it('resumes an inflight target left by a dead panel by re-checking it', async () => {
    const { reduce } = await import('../logic/runMachine');
    let r = record(2);
    r = reduce(r, { type: 'conversationStart', threadId: 't1' }, 1);
    r = reduce(r, { type: 'inflight', threadId: 't1', key: 'k0' }, 1);
    r = reduce(r, { type: 'pause', reason: 'interrupted' }, 1);
    const f = fakes({ k0: ['gone'] });
    const out = await runLoop(reduce(r, { type: 'resume' }, 2), f.deps, f.isStopped);
    expect(f.calls).toEqual(['live:k0', 'live:k1']);
    expect(states(out)).toEqual(['deleted', 'deleted']);
  });

  it('does nothing for a run that is not running', async () => {
    const f = fakes();
    const paused = { ...record(1), state: 'paused' as const, pauseReason: 'user' as const };
    expect(await runLoop(paused, f.deps, f.isStopped)).toBe(paused);
    expect(f.calls).toEqual([]);
  });
});
