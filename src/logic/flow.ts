/* Where the user is in the Find → Check → Delete flow, plus date presets. Pure. */

import type { Filters, RunState } from '../store/appStore';
import type { RunRecord } from './runMachine';

export type Stage =
  | 'idle' // nothing searched yet
  | 'finding' // reading the chat
  | 'empty' // searched, nothing matches
  | 'found' // matches listed, not checked yet
  | 'checking' // dry run in progress
  | 'checked' // dry run verified some messages: ready to delete
  | 'nothing-verified' // dry run finished but none could be confirmed as yours
  | 'deleting' // live run in progress
  | 'paused' // a run stopped (you, batch size, warning, hidden tab…) and can continue
  | 'done'; // live run finished

export function stageOf(input: {
  runState: RunState;
  hasPreview: boolean;
  matchCount: number;
  /** The run for THIS chat, if any. */
  run: Pick<RunRecord, 'mode' | 'state'> | null;
  /** A finished dry run verified exactly the current match set. */
  dryOk: boolean;
  verifiedCount: number;
}): Stage {
  const { runState, hasPreview, matchCount, run, dryOk, verifiedCount } = input;
  if (runState === 'previewing') return 'finding';
  if (run?.state === 'running') return run.mode === 'dry' ? 'checking' : 'deleting';
  if (run?.state === 'paused') return 'paused';
  if (run?.mode === 'live' && run.state === 'done') return 'done';
  if (!hasPreview) return 'idle';
  if (matchCount === 0) return 'empty';
  if (dryOk) return verifiedCount > 0 ? 'checked' : 'nothing-verified';
  return 'found';
}

/** Rough duration for `n` messages: each takes several paced clicks (0.4–1.2 s apart). */
export function estimateMinutes(n: number, mode: 'dry' | 'live'): number {
  const secondsEach = mode === 'dry' ? 5 : 6;
  return Math.max(1, Math.ceil((n * secondsEach) / 60));
}

export type DatePreset = 'all' | 'last30' | 'olderYear' | 'custom';

const DAY = 86_400_000;

/** Local yyyy-mm-dd, as used by <input type="date">. */
export function ymd(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')}`;
}

/** The date range a preset stands for (empty string = open-ended). */
export function presetRange(
  preset: Exclude<DatePreset, 'custom'>,
  now: number,
): Pick<Filters, 'fromDate' | 'toDate'> {
  if (preset === 'last30') return { fromDate: ymd(now - 30 * DAY), toDate: '' };
  if (preset === 'olderYear') return { fromDate: '', toDate: ymd(now - 365 * DAY) };
  return { fromDate: '', toDate: '' };
}

/** Which preset the current dates correspond to (anything else is a custom range). */
export function presetOf(filters: Filters, now: number): DatePreset {
  const from = filters.fromDate || '';
  const to = filters.toDate || '';
  const presets: Array<Exclude<DatePreset, 'custom'>> = ['all', 'last30', 'olderYear'];
  const match = presets.find((p) => {
    const r = presetRange(p, now);
    return (r.fromDate || '') === from && (r.toDate || '') === to;
  });
  return match ?? 'custom';
}
