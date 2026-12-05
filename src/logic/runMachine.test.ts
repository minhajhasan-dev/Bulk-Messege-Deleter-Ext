import { describe, it, expect } from 'vitest';
import {
  clampBatchCap,
  createRun,
  matchHash,
  newestFirst,
  nextWork,
  reduce,
  runCounts,
  verifiedKeys,
  type RunRecord,
} from './runMachine';
import type { Message } from '../store/appStore';

const msg = (
  id: string,
  ts: number | null,
  position = 0,
  extra: Partial<Message> = {},
): Message => ({
  id,
  author: 'me',
  text: `text ${id}`,
  timestamp: ts,
  timestampLabel: 'label',
  position,
  ...extra,
});

function run(messages: Message[], batchCap: number = 25, skip: string[] = []): RunRecord {
  return createRun({
    runId: 'r1',
    mode: 'live',
    filters: {},
    batchCap,
    conversation: { threadId: 't1', name: 'Alice' },
    messages,
    skipKeys: new Set(skip),
    now: 1,
  });
}

describe('createRun', () => {
  it('orders targets newest first, last row of a group first', () => {
    const r = run([msg('a', 100, 0), msg('b', 300, 0), msg('c', 100, 1), msg('d', 200, 0)]);
    expect(r.conversations[0].targets.map((t) => t.key)).toEqual(['b', 'd', 'c', 'a']);
  });

  it('never targets unknown timestamps, unsent placeholders, other authors or skipped keys', () => {
    const r = run(
      [
        msg('ok', 100),
        msg('nots', null),
        msg('unsent', 100, 1, { unsent: true }),
        msg('them', 100, 2, { author: 'them' }),
        msg('unk', 100, 3, { author: 'unknown' }),
        msg('gone', 100, 4),
      ],
      25,
      ['gone'],
    );
    expect(r.conversations[0].targets.map((t) => t.key)).toEqual(['ok']);
  });

  it('never takes a message that was read from a different chat', () => {
    const r = run([msg('ok', 2, 0, { threadId: 't1' }), msg('other', 1, 0, { threadId: 't2' })]);
    expect(r.conversations[0].targets.map((t) => t.key)).toEqual(['ok']);
  });

  it('clamps the batch cap and hashes the match set order-independently', () => {
    expect(run([msg('a', 1)], 0).batchCap).toBe(1);
    expect(run([msg('a', 1)], 1000).batchCap).toBe(200);
    expect(clampBatchCap(Number.NaN)).toBe(25);
    expect(matchHash(['a', 'b'])).toBe(matchHash(['b', 'a']));
    expect(matchHash(['a', 'b'])).not.toBe(matchHash(['a']));
  });

  it('newestFirst sorts by timestamp then position, both descending', () => {
    const list = [msg('x', 1, 0), msg('y', 2, 0), msg('z', 1, 5)].sort(newestFirst);
    expect(list.map((m) => m.id)).toEqual(['y', 'z', 'x']);
  });
});

describe('reduce / nextWork', () => {
  it('walks open → targets → close → done', () => {
    let r = run([msg('a', 2), msg('b', 1)]);
    expect(nextWork(r)?.kind).toBe('open');
    r = reduce(r, { type: 'conversationStart', threadId: 't1' }, 2);
    const w = nextWork(r);
    expect(w?.kind === 'target' && w.target.key).toBe('a');
    r = reduce(r, { type: 'inflight', threadId: 't1', key: 'a' }, 3);
    // An inflight target is offered again (resume re-checks it).
    const w2 = nextWork(r);
    expect(w2?.kind === 'target' && w2.target.key).toBe('a');
    r = reduce(r, { type: 'result', threadId: 't1', key: 'a', state: 'deleted' }, 4);
    r = reduce(r, { type: 'result', threadId: 't1', key: 'b', state: 'skipped', reason: 'x' }, 5);
    expect(nextWork(r)?.kind).toBe('close');
    r = reduce(r, { type: 'conversationDone', threadId: 't1' }, 6);
    expect(nextWork(r)).toBeNull();
    expect(runCounts(r)).toMatchObject({ deleted: 1, skipped: 1, total: 2 });
    expect(r.segmentCount).toBe(1);
    expect(r.updatedAt).toBe(6);
  });

  it('retry counts an attempt and keeps the target pending', () => {
    let r = run([msg('a', 1)]);
    r = reduce(r, { type: 'retry', threadId: 't1', key: 'a', reason: 'menu' }, 2);
    expect(r.conversations[0].targets[0]).toMatchObject({ state: 'pending', attempts: 1 });
  });

  it('release puts an inflight target back to pending without counting', () => {
    let r = run([msg('a', 1)]);
    r = reduce(r, { type: 'inflight', threadId: 't1', key: 'a' }, 2);
    r = reduce(r, { type: 'release', threadId: 't1', key: 'a' }, 3);
    expect(r.conversations[0].targets[0]).toMatchObject({ state: 'pending', attempts: 0 });
  });

  it('pause / resume: cap resets the segment, circuit resets failures', () => {
    let r = run([msg('a', 1)]);
    r = { ...r, segmentCount: 25 };
    r = reduce(r, { type: 'pause', reason: 'cap' }, 2);
    expect(r).toMatchObject({ state: 'paused', pauseReason: 'cap' });
    r = reduce(r, { type: 'resume' }, 3);
    expect(r).toMatchObject({ state: 'running', segmentCount: 0, pauseReason: null });
    r = reduce({ ...r, segmentCount: 3 }, { type: 'pause', reason: 'user' }, 4);
    r = reduce(r, { type: 'resume' }, 5);
    expect(r.segmentCount).toBe(3);
  });

  it('pausing twice keeps the first reason; resuming a running run is a no-op', () => {
    let r = run([msg('a', 1)]);
    r = reduce(r, { type: 'pause', reason: 'blocked' }, 2);
    r = reduce(r, { type: 'pause', reason: 'user' }, 3);
    expect(r.pauseReason).toBe('blocked');
    const running = run([msg('a', 1)]);
    expect(reduce(running, { type: 'resume' }, 2)).toBe(running);
  });

  it('three conversation failures in a row trip the circuit breaker', () => {
    let r = run([msg('a', 1)]);
    r = { ...r, consecutiveFailures: 2 };
    r = reduce(r, { type: 'conversationFailed', threadId: 't1', error: 'x' }, 2);
    expect(r).toMatchObject({ state: 'paused', pauseReason: 'circuit', consecutiveFailures: 3 });
    expect(r.conversations[0]).toMatchObject({ status: 'failed', error: 'x' });
  });

  it('verifiedKeys lists only dry-run verified targets', () => {
    let r = run([msg('a', 2), msg('b', 1)]);
    r = reduce(r, { type: 'result', threadId: 't1', key: 'a', state: 'verified' }, 2);
    r = reduce(r, { type: 'result', threadId: 't1', key: 'b', state: 'skipped' }, 3);
    expect(verifiedKeys(r)).toEqual(['a']);
  });
});
