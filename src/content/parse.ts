/* Pure parsing helpers used by the Messenger adapter. No DOM access here: the adapter extracts
 * strings with SELECTORS and hands them to these functions. Anything that does not parse returns
 * null — never a guess.
 */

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

/**
 * Parse the age label shown in the chats list into an epoch ms (English UI only).
 * Accepts: "now", "5m", "3 h", "2d", "1w", "1y" (optionally "… ago"), weekday ("Mon"),
 * "Jan 3", "3 Jan", "Jan 3, 2023", "3 Jan 2023", and clock times ("3:42 PM", "15:42").
 * Precision is whatever the label carries: day labels resolve to local midnight.
 */
export function parseListAge(raw: string, now: number): number | null {
  const label = raw.replace(/[·•]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!label || label.length > 24) return null;

  if (label === 'now' || label === 'just now') return now;

  const rel = /^(\d{1,3}) ?([a-z]+)(?: ago)?$/.exec(label);
  const unit = rel ? UNITS.find(([re]) => re.test(rel[2])) : undefined;
  // "3 jan" also has this shape; fall through to the date forms if the unit is unknown.
  if (rel && unit) return now - Number(rel[1]) * unit[1];

  const wd = /^(sun|mon|tue|wed|thu|fri|sat)[a-z]*$/.exec(label);
  if (wd) {
    const target = WEEKDAYS.indexOf(wd[1]);
    const today = new Date(now).getDay();
    const back = (today - target + 7) % 7 || 7;
    const d = new Date(localMidnight(now));
    d.setDate(d.getDate() - back);
    return d.getTime();
  }

  const md =
    /^([a-z]{3,9})\.? (\d{1,2})(?:,? (\d{4}))?$/.exec(label) ??
    /^(\d{1,2}) ([a-z]{3,9})\.?(?:,? (\d{4}))?$/.exec(label);
  if (md) {
    const monthFirst = /^[a-z]/.test(md[1]);
    const mIdx = monthIndex(monthFirst ? md[1] : md[2]);
    const day = Number(monthFirst ? md[2] : md[1]);
    if (mIdx < 0) return null;
    if (md[3]) return validDate(Number(md[3]), mIdx, day);
    const thisYear = new Date(now).getFullYear();
    const ts = validDate(thisYear, mIdx, day);
    if (ts === null) return null;
    return ts > now ? validDate(thisYear - 1, mIdx, day) : ts;
  }

  const clock = /^(\d{1,2}):(\d{2}) ?(am|pm)?$/.exec(label);
  if (clock) {
    let h = Number(clock[1]);
    const min = Number(clock[2]);
    if (min > 59) return null;
    if (clock[3]) {
      if (h < 1 || h > 12) return null;
      h = (h % 12) + (clock[3] === 'pm' ? 12 : 0);
    } else if (h > 23) return null;
    const d = new Date(localMidnight(now));
    d.setHours(h, min, 0, 0);
    // A clock time later than now refers to yesterday.
    if (d.getTime() > now + MINUTE) d.setDate(d.getDate() - 1);
    return d.getTime();
  }

  return null;
}
