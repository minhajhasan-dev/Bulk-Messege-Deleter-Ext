/* Pure parsing helpers used by the Messenger adapter. No DOM access here: the adapter extracts
 * strings with SELECTORS and hands them to these functions. Anything that does not parse returns
 * null — never a guess.
 */

import { classifyAuthorship, type AuthorshipSignals } from '../logic/authorship';
import type { MessageRecord } from '../extension/shared/protocol';

export type ThreadRef = { id: string; e2ee: boolean };

const THREAD_PATH = /^\/(?:messages\/)?(e2ee\/)?t\/([A-Za-z0-9._-]+)\/?$/;

/**
 * Thread id from a conversation href. Handles facebook.com `/messages/t/<id>`,
 * `/messages/e2ee/t/<id>` and messenger.com `/t/<id>`, `/e2ee/t/<id>`; relative or absolute.
 */
export function parseThreadIdFromHref(href: string): ThreadRef | null {
  let path: string;
  try {
    path = new URL(href, 'https://www.facebook.com').pathname;
  } catch {
    return null;
  }
  const m = THREAD_PATH.exec(path);
  if (!m) return null;
  return { id: m[2], e2ee: Boolean(m[1]) };
}

/** Stable thread key: e2ee threads are prefixed so they never collide with a plain thread id. */
export function threadKey(ref: ThreadRef): string {
  return ref.e2ee ? `e2ee:${ref.id}` : ref.id;
}

const AVATAR_HOST = /^https:\/\/([a-z0-9-]+\.)*(fbcdn\.net|facebook\.com|fbsbx\.com)\//i;

/** A profile picture URL we are willing to show: https on Facebook's own CDN, else null. */
export function safeAvatarUrl(raw: string | null | undefined): string | null {
  const url = (raw ?? '').trim();
  // Emoji and interface artwork come from the same CDN; they are not profile pictures.
  if (/\/(emoji\.php|rsrc\.php|images\/emoji)\//i.test(url)) return null;
  return AVATAR_HOST.test(url) ? url : null;
}

/** True for the pages the adapter supports: facebook.com/messages/* and messenger.com/*. */
export function isMessengerUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  if (host === 'messenger.com' || host.endsWith('.messenger.com')) return true;
  if (host === 'facebook.com' || host.endsWith('.facebook.com')) {
    return u.pathname === '/messages' || u.pathname.startsWith('/messages/');
  }
  return false;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const UNITS: Array<[RegExp, number]> = [
  [/^(m|min|mins|minute|minutes)$/, MINUTE],
  [/^(h|hr|hrs|hour|hours)$/, HOUR],
  [/^(d|day|days)$/, DAY],
  [/^(w|wk|wks|week|weeks)$/, 7 * DAY],
  [/^(y|yr|yrs|year|years)$/, 365 * DAY],
];

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function localMidnight(ts: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Local midnight for y/m/d, or null if the date does not exist (e.g. Feb 30). */
function validDate(year: number, monthIdx: number, day: number): number | null {
  if (monthIdx < 0 || monthIdx > 11 || day < 1 || day > 31) return null;
  const d = new Date(year, monthIdx, day);
  if (d.getMonth() !== monthIdx || d.getDate() !== day) return null;
  return d.getTime();
}

function monthIndex(word: string): number {
  return MONTHS.indexOf(word.slice(0, 3));
}

/** Local midnight of the most recent past `weekday` (0=Sun). Same weekday as today = 7 days ago. */
function pastWeekday(target: number, now: number): number {
  const back = (new Date(now).getDay() - target + 7) % 7 || 7;
  const d = new Date(localMidnight(now));
  d.setDate(d.getDate() - back);
  return d.getTime();
}

/** Local midnight for a month/day without a year: this year, or last year if that is ahead. */
function recentMonthDay(mIdx: number, day: number, now: number): number | null {
  const thisYear = new Date(now).getFullYear();
  const ts = validDate(thisYear, mIdx, day);
  if (ts === null) return null;
  return ts > now ? validDate(thisYear - 1, mIdx, day) : ts;
}

/**
 * Parse an English date phrase to local midnight: "today", "yesterday", weekday, "Jan 3",
 * "3 Jan", "Jan 3 2023", "3 Jan 2023", "1/3/24". Input is lower-case, commas removed.
 */
function parseDateWords(label: string, now: number): number | null {
  if (label === 'today') return localMidnight(now);
  if (label === 'yesterday') {
    const d = new Date(localMidnight(now));
    d.setDate(d.getDate() - 1);
    return d.getTime();
  }
  const wd = /^(sun|mon|tue|wed|thu|fri|sat)[a-z]*$/.exec(label);
  if (wd) return pastWeekday(WEEKDAYS.indexOf(wd[1]), now);

  const md =
    /^([a-z]{3,9})\.? (\d{1,2})(?: (\d{4}))?$/.exec(label) ??
    /^(\d{1,2}) ([a-z]{3,9})\.?(?: (\d{4}))?$/.exec(label);
  if (md) {
    const monthFirst = /^[a-z]/.test(md[1]);
    const mIdx = monthIndex(monthFirst ? md[1] : md[2]);
    const day = Number(monthFirst ? md[2] : md[1]);
    if (mIdx < 0) return null;
    return md[3] ? validDate(Number(md[3]), mIdx, day) : recentMonthDay(mIdx, day, now);
  }

  // US numeric date: m/d/yy or m/d/yyyy
  const num = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(label);
  if (num) {
    const y = num[3].length === 2 ? 2000 + Number(num[3]) : Number(num[3]);
    return validDate(y, Number(num[1]) - 1, Number(num[2]));
  }
  return null;
}

/** "3:42 pm" / "15:42" → minutes since midnight, or null. */
function parseClock(label: string): number | null {
  const clock = /^(\d{1,2}):(\d{2}) ?(am|pm)?$/.exec(label);
  if (!clock) return null;
  let h = Number(clock[1]);
  const min = Number(clock[2]);
  if (min > 59) return null;
  if (clock[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (clock[3] === 'pm' ? 12 : 0);
  } else if (h > 23) return null;
  return h * 60 + min;
}

function atMinutes(midnight: number, minutes: number): number {
  const d = new Date(midnight);
  d.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
  return d.getTime();
}

function clean(raw: string): string {
  return raw.replace(/[·•]/g, ' ').replace(/,/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Parse the age label shown in the chats list into an epoch ms (English UI only).
 * Accepts: "now", "5m", "3 h", "2d", "1w", "1y" (optionally "… ago"), weekday ("Mon"),
 * "Jan 3", "3 Jan", "Jan 3, 2023", "3 Jan 2023", and clock times ("3:42 PM", "15:42").
 * Precision is whatever the label carries: day labels resolve to local midnight.
 */
export function parseListAge(raw: string, now: number): number | null {
  const label = clean(raw);
  if (!label || label.length > 24) return null;

  if (label === 'now' || label === 'just now') return now;

  const rel = /^(\d{1,3}) ?([a-z]+)(?: ago)?$/.exec(label);
  const unit = rel ? UNITS.find(([re]) => re.test(rel[2])) : undefined;
  // "3 jan" also has this shape; fall through to the date forms if the unit is unknown.
  if (rel && unit) return now - Number(rel[1]) * unit[1];

  const day = parseDateWords(label, now);
  if (day !== null) return day;

  const minutes = parseClock(label);
  if (minutes !== null) {
    const ts = atMinutes(localMidnight(now), minutes);
    // A clock time later than now refers to yesterday.
    return ts > now + MINUTE ? ts - DAY : ts;
  }

  return null;
}

/**
 * Parse a timestamp divider from an open thread (English UI only) to epoch ms:
 * "3:42 PM", "Today at 3:42 PM", "Yesterday at 15:42", "Mon 3:42 PM", "Monday at 3:42 PM",
 * "Jan 3 at 3:42 PM", "3 Jan, 15:42", "Jan 3, 2024, 3:42 PM", "1/3/24, 3:42 PM", or a date alone.
 */
export function parseSeparatorTimestamp(raw: string, now: number): number | null {
  const label = clean(raw).replace(/ at /g, ' ');
  if (!label || label.length > 40) return null;

  const timeMatch = / ?(\d{1,2}:\d{2}(?: ?(?:am|pm))?)$/.exec(label);
  const minutes = timeMatch ? parseClock(timeMatch[1]) : null;
  if (timeMatch && minutes === null) return null;
  const datePart = timeMatch ? label.slice(0, timeMatch.index).trim() : label;

  if (!datePart) {
    if (minutes === null) return null;
    const ts = atMinutes(localMidnight(now), minutes);
    return ts > now + MINUTE ? ts - DAY : ts;
  }
  const midnight = parseDateWords(datePart, now);
  if (midnight === null) return null;
  return minutes === null ? midnight : atMinutes(midnight, minutes);
}

// ── message identity ──────────────────────────────────────────────────────────────────────────

/** Collapse whitespace and normalise Unicode so the same text always compares equal. */
export function normalizeText(s: string): string {
  return s.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/* eslint-disable no-bitwise -- a hash function is bit arithmetic by definition */
function fnv1a32(input: string, seed: number): string {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}
/* eslint-enable no-bitwise */

/** 64-bit (two seeded FNV-1a 32) hex hash. Not cryptographic; just a compact stable id. */
export function hash64(input: string): string {
  return fnv1a32(input, 0x811c9dc5) + fnv1a32(input, 0x01234567);
}

/**
 * Stable id for a message: thread + its group's timestamp (or raw label if unparseable) +
 * its position inside the group + text + attachment flag. Position is stable while messages
 * are deleted newest-first, because deleting a later row never moves an earlier one.
 */
export function messageKey(parts: {
  threadId: string;
  anchor: string;
  position: number;
  text: string;
  hasAttachment: boolean;
}): string {
  return hash64(
    [
      parts.threadId,
      parts.anchor,
      String(parts.position),
      parts.text,
      parts.hasAttachment ? '1' : '0',
    ].join('\u0001'),
  );
}

/** Group anchor used in keys: the parsed timestamp when available, else the raw label. */
export function groupAnchor(timestamp: number | null, label: string): string {
  return timestamp !== null ? `t${timestamp}` : `l${label}`;
}

// ── thread windows ────────────────────────────────────────────────────────────────────────────

/** One row of an open thread as the adapter read it. Signals stay plain data. */
export type ThreadToken =
  | { kind: 'separator'; label: string }
  | {
      kind: 'message';
      text: string;
      hasAttachment: boolean;
      unsent: boolean;
      signals: AuthorshipSignals;
    };

function sameToken(a: ThreadToken, b: ThreadToken): boolean {
  if (a.kind === 'separator') return b.kind === 'separator' && a.label === b.label;
  if (b.kind === 'separator') return false;
  return a.text === b.text && a.hasAttachment === b.hasAttachment && a.unsent === b.unsent;
}

/**
 * Append a newly read window (`win`) to what was read so far (`acc`), dropping the overlap:
 * the largest k such that the last k tokens of `acc` equal the first k of `win`.
 * `overlap` is 0 when nothing lines up — a possible gap, which the caller logs.
 */
export function mergeWindows(
  acc: ThreadToken[],
  win: ThreadToken[],
): { merged: ThreadToken[]; overlap: number } {
  if (acc.length === 0) return { merged: [...win], overlap: 0 };
  for (let k = Math.min(acc.length, win.length); k > 0; k -= 1) {
    let match = true;
    for (let i = 0; i < k && match; i += 1) {
      match = sameToken(acc[acc.length - k + i], win[i]);
    }
    if (match) return { merged: [...acc, ...win.slice(k)], overlap: k };
  }
  return { merged: [...acc, ...win], overlap: 0 };
}

/**
 * Turn a top-to-bottom token sequence into message records. Each message belongs to the
 * nearest separator above it; messages above the first separator get timestamp null (and so
 * are never deletion targets). Positions count message rows within a group, from 0.
 */
export function buildRecords(
  threadId: string,
  tokens: ThreadToken[],
  now: number,
): MessageRecord[] {
  const out: MessageRecord[] = [];
  let label = '';
  let timestamp: number | null = null;
  let position = 0;
  tokens.forEach((tok) => {
    if (tok.kind === 'separator') {
      label = tok.label;
      timestamp = parseSeparatorTimestamp(tok.label, now);
      position = 0;
      return;
    }
    const text = normalizeText(tok.text);
    out.push({
      key: messageKey({
        threadId,
        anchor: groupAnchor(timestamp, label),
        position,
        text,
        hasAttachment: tok.hasAttachment,
      }),
      threadId,
      // A placeholder is never yours to delete, whatever the other signals say.
      author: tok.unsent ? 'unknown' : classifyAuthorship(tok.signals),
      text,
      hasAttachment: tok.hasAttachment,
      unsent: tok.unsent,
      timestamp,
      timestampLabel: label,
      position,
    });
    position += 1;
  });
  return out;
}
