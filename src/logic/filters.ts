import type { Filters, Message } from '../store/appStore';

function toMidnight(ts: number): number {
  const d = new Date(ts);
  const dd = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  return dd.getTime();
}

/**
 * Parse a `yyyy-mm-dd` date-input value as LOCAL midnight (+ dayOffset days).
 * `new Date('yyyy-mm-dd')` would parse as UTC midnight, which disagrees with the
 * local-time time window and histogram.
 */
function localDayStart(ymd: string, dayOffset = 0): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + dayOffset).getTime();
}

/** Start of the From date (local midnight), or null: how far back history must be loaded. */
export function filterStartTs(filters: Filters): number | null {
  return filters.fromDate ? localDayStart(filters.fromDate) : null;
}

/**
 * Match predicate. Only your own messages ever match, and never a message whose timestamp is
 * unknown or that is already an unsent placeholder. Timestamps are per group (the divider
 * above the message), so date and time-window filters apply at group granularity.
 */
export function buildPredicate(filters: Filters): (m: Message) => boolean {
  const fromDateTs = filters.fromDate ? localDayStart(filters.fromDate) : null;
  const nextDayTs = filters.toDate ? localDayStart(filters.toDate, 1) : null;
  const toDateTsInc = nextDayTs === null ? null : nextDayTs - 1;
  const kw = (filters.keyword || '').trim().toLowerCase();
  const { timeWindow } = filters;
  const textOnly = filters.type === 'textOnly';

  return (m: Message) => {
    const ts = m.timestamp;
    if (ts === null || m.unsent) return false;
    if (fromDateTs !== null && ts < fromDateTs) return false;
    if (toDateTsInc !== null && ts > toDateTsInc) return false;

    if (timeWindow) {
      const mins = new Date(ts).getHours() * 60 + new Date(ts).getMinutes();
      const { startMinutes, endMinutes } = timeWindow;
      if (startMinutes <= endMinutes) {
        if (mins < startMinutes || mins > endMinutes) return false;
      } else if (mins > endMinutes && mins < startMinutes) return false;
    }

    if (textOnly && m.hasAttachment) return false;

    if (kw) {
      const hay = `${m.text || ''}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }

    return m.author === 'me';
  };
}

export function applyFilters(messages: Message[], filters: Filters): Message[] {
  const pred = buildPredicate(filters);
  return messages.filter(pred);
}

export function histogramByDate(messages: Message[]): { date: string; count: number }[] {
  const map = new Map<string, number>();
  messages.forEach((m) => {
    if (m.timestamp === null) return;
    const d = new Date(toMidnight(m.timestamp));
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    map.set(key, (map.get(key) || 0) + 1);
  });
  return Array.from(map.entries())
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([date, count]) => ({ date, count }));
}
