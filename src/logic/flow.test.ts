import { describe, it, expect } from 'vitest';
import { estimateMinutes, presetOf, presetRange, stageOf, ymd } from './flow';

const base = {
  runState: 'idle' as const,
  hasPreview: true,
  matchCount: 3,
  run: null,
  dryOk: false,
  verifiedCount: 0,
};

describe('stageOf', () => {
  it('walks find → check → delete', () => {
    expect(stageOf({ ...base, hasPreview: false })).toBe('idle');
    expect(stageOf({ ...base, runState: 'previewing' })).toBe('finding');
    expect(stageOf({ ...base, matchCount: 0 })).toBe('empty');
    expect(stageOf(base)).toBe('found');
    expect(stageOf({ ...base, run: { mode: 'dry', state: 'running' } })).toBe('checking');
    expect(stageOf({ ...base, dryOk: true, verifiedCount: 2 })).toBe('checked');
    expect(stageOf({ ...base, dryOk: true, verifiedCount: 0 })).toBe('nothing-verified');
    expect(stageOf({ ...base, run: { mode: 'live', state: 'running' } })).toBe('deleting');
    expect(stageOf({ ...base, run: { mode: 'live', state: 'paused' } })).toBe('paused');
    expect(stageOf({ ...base, run: { mode: 'live', state: 'done' } })).toBe('done');
  });

  it('a finished dry run on a different preview does not unlock delete', () => {
    expect(stageOf({ ...base, run: { mode: 'dry', state: 'done' }, dryOk: false })).toBe('found');
  });
});

describe('date presets', () => {
  const now = new Date(2026, 11, 5, 15, 0).getTime();
  it('maps presets to ranges and back', () => {
    expect(presetRange('all', now)).toEqual({ fromDate: '', toDate: '' });
    expect(presetRange('last30', now)).toEqual({ fromDate: '2026-11-05', toDate: '' });
    expect(presetRange('olderYear', now)).toEqual({ fromDate: '', toDate: '2025-12-05' });
    expect(presetOf({}, now)).toBe('all');
    expect(presetOf({ fromDate: '2026-11-05' }, now)).toBe('last30');
    expect(presetOf({ toDate: '2025-12-05' }, now)).toBe('olderYear');
    expect(presetOf({ fromDate: '2020-01-01' }, now)).toBe('custom');
  });

  it('formats local dates and estimates duration', () => {
    expect(ymd(new Date(2026, 0, 9).getTime())).toBe('2026-01-09');
    expect(estimateMinutes(1, 'dry')).toBe(1);
    expect(estimateMinutes(120, 'live')).toBe(12);
  });
});
