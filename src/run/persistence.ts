/* Run state, deletion log and deleted-key memory in chrome.storage.local (localStorage in dev).
 * Everything read back is validated; anything malformed is treated as absent.
 */

import { storageGet, storageSet } from '../extension/shared/extensionApi';
import type { DeletedRow } from '../logic/csv';
import { reduce, type RunRecord } from '../logic/runMachine';

export const RUN_KEY = 'bmd.run.v1';
export const LOG_KEY = 'bmd.log.v1';
export const DELETED_KEY = 'bmd.deleted.v1';

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

export function isRunRecord(x: unknown): x is RunRecord {
  if (!isObject(x) || x.version !== 1 || typeof x.runId !== 'string') return false;
  if (x.mode !== 'dry' && x.mode !== 'live') return false;
  if (!['running', 'paused', 'done', 'error'].includes(String(x.state))) return false;
  if (typeof x.batchCap !== 'number' || typeof x.segmentCount !== 'number') return false;
  if (!Array.isArray(x.conversations)) return false;
  return x.conversations.every(
    (c) =>
      isObject(c) &&
      typeof c.threadId === 'string' &&
      Array.isArray(c.targets) &&
      c.targets.every(
        (t) =>
          isObject(t) &&
          typeof t.key === 'string' &&
          typeof t.timestamp === 'number' &&
          typeof t.position === 'number' &&
          typeof t.text === 'string' &&
          typeof t.state === 'string',
      ),
  );
}

function isDeletedRow(x: unknown): x is DeletedRow {
  return (
    isObject(x) &&
    typeof x.runId === 'string' &&
    typeof x.key === 'string' &&
    typeof x.threadId === 'string' &&
    typeof x.deletedAt === 'number' &&
    typeof x.messageTimestamp === 'number' &&
    typeof x.text === 'string'
  );
}

export async function saveRun(r: RunRecord | null): Promise<void> {
  await storageSet(RUN_KEY, r);
}

/**
 * The persisted run, if any. A run that was still 'running' means the panel closed (or
 * crashed) mid-run: it comes back paused(interrupted) so nothing restarts by itself.
 */
export async function loadRun(now: number = Date.now()): Promise<RunRecord | null> {
  const raw = await storageGet(RUN_KEY);
  if (!isRunRecord(raw)) return null;
  if (raw.state !== 'running') return raw;
  const paused = reduce(raw, { type: 'pause', reason: 'interrupted' }, now);
  await saveRun(paused);
  return paused;
}

export async function loadLog(): Promise<DeletedRow[]> {
  const raw = await storageGet(LOG_KEY);
  return Array.isArray(raw) ? raw.filter(isDeletedRow) : [];
}

export async function appendLog(row: DeletedRow): Promise<number> {
  const rows = await loadLog();
  rows.push(row);
  await storageSet(LOG_KEY, rows);
  return rows.length;
}

export async function clearLog(): Promise<void> {
  await storageSet(LOG_KEY, []);
}

async function loadDeletedMap(): Promise<Record<string, string[]>> {
  const raw = await storageGet(DELETED_KEY);
  if (!isObject(raw)) return {};
  const out: Record<string, string[]> = {};
  Object.entries(raw).forEach(([k, v]) => {
    if (Array.isArray(v)) out[k] = v.filter((x): x is string => typeof x === 'string');
  });
  return out;
}

/** Keys already deleted in `threadId` by earlier runs. */
export async function loadDeletedKeys(threadId: string): Promise<Set<string>> {
  return new Set((await loadDeletedMap())[threadId] ?? []);
}

export async function addDeletedKey(threadId: string, key: string): Promise<void> {
  const map = await loadDeletedMap();
  const keys = new Set(map[threadId] ?? []);
  keys.add(key);
  map[threadId] = Array.from(keys);
  await storageSet(DELETED_KEY, map);
}
