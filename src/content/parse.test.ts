import { describe, it, expect } from 'vitest';
import type { AuthorshipSignals } from '../logic/authorship';
import {
  buildRecords,
  groupAnchor,
  hash64,
  isMessengerUrl,
  mergeWindows,
  messageKey,
  normalizeText,
  parseListAge,
  parseSeparatorTimestamp,
  parseThreadIdFromHref,
  safeAvatarUrl,
  threadKey,
  type ThreadToken,
} from './parse';

describe('parseThreadIdFromHref', () => {
  it('parses facebook.com thread links', () => {
    expect(parseThreadIdFromHref('/messages/t/1234567890/')).toEqual({
      id: '1234567890',
      e2ee: false,
    });
    expect(parseThreadIdFromHref('https://www.facebook.com/messages/t/jane.doe')).toEqual({
      id: 'jane.doe',
      e2ee: false,
    });
  });

  it('parses end-to-end encrypted thread links', () => {
    expect(parseThreadIdFromHref('/messages/e2ee/t/987/')).toEqual({ id: '987', e2ee: true });
    expect(parseThreadIdFromHref('https://www.messenger.com/e2ee/t/987')).toEqual({
      id: '987',
      e2ee: true,
    });
  });

  it('parses messenger.com thread links', () => {
    expect(parseThreadIdFromHref('https://www.messenger.com/t/42/')).toEqual({
      id: '42',
      e2ee: false,
    });
  });

  it('ignores query strings and rejects non-thread links', () => {
    expect(parseThreadIdFromHref('/messages/t/42/?ref=x')).toEqual({ id: '42', e2ee: false });
    expect(parseThreadIdFromHref('/messages/')).toBeNull();
    expect(parseThreadIdFromHref('/profile.php?id=4')).toBeNull();
    expect(parseThreadIdFromHref('/messages/t/42/media')).toBeNull();
  });

  it('builds distinct keys for plain and e2ee threads', () => {
    expect(threadKey({ id: '42', e2ee: false })).toBe('42');
    expect(threadKey({ id: '42', e2ee: true })).toBe('e2ee:42');
  });
});

describe('isMessengerUrl', () => {
  it('accepts supported pages', () => {
    expect(isMessengerUrl('https://www.facebook.com/messages/t/1')).toBe(true);
    expect(isMessengerUrl('https://www.facebook.com/messages')).toBe(true);
    expect(isMessengerUrl('https://www.messenger.com/')).toBe(true);
  });

  it('rejects other pages', () => {
    expect(isMessengerUrl('https://www.facebook.com/')).toBe(false);
    expect(isMessengerUrl('https://www.facebook.com/messagesfoo')).toBe(false);
    expect(isMessengerUrl('https://evil-facebook.com/messages')).toBe(false);
    expect(isMessengerUrl('http://www.messenger.com/')).toBe(false);
    expect(isMessengerUrl(null)).toBe(false);
    expect(isMessengerUrl('not a url')).toBe(false);
  });
});

describe('parseListAge', () => {
  // Saturday 2026-12-05 15:00 local time.
  const now = new Date(2026, 11, 5, 15, 0).getTime();
  const at = (y: number, m: number, d: number, h = 0, min = 0) =>
    new Date(y, m, d, h, min).getTime();

  it('parses relative ages', () => {
    expect(parseListAge('now', now)).toBe(now);
    expect(parseListAge('5m', now)).toBe(now - 5 * 60_000);
    expect(parseListAge('3h', now)).toBe(now - 3 * 3_600_000);
    expect(parseListAge('· 2d', now)).toBe(now - 2 * 86_400_000);
    expect(parseListAge('1 w', now)).toBe(now - 7 * 86_400_000);
    expect(parseListAge('2 hours ago', now)).toBe(now - 2 * 3_600_000);
  });

  it('parses weekdays as the most recent past day', () => {
    expect(parseListAge('Mon', now)).toBe(at(2026, 10, 30));
    expect(parseListAge('Friday', now)).toBe(at(2026, 11, 4));
    // Same weekday as today means a week ago (today would be shown as a time).
    expect(parseListAge('Sat', now)).toBe(at(2026, 10, 28));
  });

  it('parses month/day with and without year', () => {
    expect(parseListAge('Jan 3', now)).toBe(at(2026, 0, 3));
    expect(parseListAge('3 Jan', now)).toBe(at(2026, 0, 3));
    expect(parseListAge('Dec 25', now)).toBe(at(2025, 11, 25)); // future → last year
    expect(parseListAge('Jan 3, 2023', now)).toBe(at(2023, 0, 3));
    expect(parseListAge('3 Sept 2023', now)).toBe(at(2023, 8, 3));
  });

  it('parses clock times as today, or yesterday if in the future', () => {
    expect(parseListAge('3:42 AM', now)).toBe(at(2026, 11, 5, 3, 42));
    expect(parseListAge('12:05 pm', now)).toBe(at(2026, 11, 5, 12, 5));
    expect(parseListAge('16:30', now)).toBe(at(2026, 11, 4, 16, 30));
  });

  it('returns null for anything else', () => {
    ['', 'Alice', 'Feb 30', '13:00 pm', '25:00', '5 parsecs', 'Active now', 'Foo 3'].forEach((s) =>
      expect(parseListAge(s, now)).toBeNull(),
    );
  });
});

describe('parseSeparatorTimestamp', () => {
  // Saturday 2026-12-05 15:00 local time.
  const now = new Date(2026, 11, 5, 15, 0).getTime();
  const at = (y: number, m: number, d: number, h = 0, min = 0) =>
    new Date(y, m, d, h, min).getTime();

  it('parses time-only and relative-day dividers', () => {
    expect(parseSeparatorTimestamp('3:42 PM', now)).toBe(at(2026, 11, 5, 15, 42) - 86_400_000);
    expect(parseSeparatorTimestamp('9:05 AM', now)).toBe(at(2026, 11, 5, 9, 5));
    expect(parseSeparatorTimestamp('Today at 2:10 PM', now)).toBe(at(2026, 11, 5, 14, 10));
    expect(parseSeparatorTimestamp('Yesterday at 23:59', now)).toBe(at(2026, 11, 4, 23, 59));
  });

  it('parses weekday dividers', () => {
    expect(parseSeparatorTimestamp('Mon 3:42 PM', now)).toBe(at(2026, 10, 30, 15, 42));
    expect(parseSeparatorTimestamp('Wednesday at 08:00', now)).toBe(at(2026, 11, 2, 8, 0));
  });

  it('parses dated dividers', () => {
    expect(parseSeparatorTimestamp('Jan 3 at 3:42 PM', now)).toBe(at(2026, 0, 3, 15, 42));
    expect(parseSeparatorTimestamp('3 Jan, 15:42', now)).toBe(at(2026, 0, 3, 15, 42));
    expect(parseSeparatorTimestamp('Jan 3, 2024, 3:42 PM', now)).toBe(at(2024, 0, 3, 15, 42));
    expect(parseSeparatorTimestamp('January 3, 2024 at 3:42 PM', now)).toBe(at(2024, 0, 3, 15, 42));
    expect(parseSeparatorTimestamp('1/3/24, 3:42 PM', now)).toBe(at(2024, 0, 3, 15, 42));
    expect(parseSeparatorTimestamp('Dec 25 at 10:00', now)).toBe(at(2025, 11, 25, 10, 0));
    expect(parseSeparatorTimestamp('Mar 4, 2024', now)).toBe(at(2024, 2, 4));
  });

  it('returns null for anything else', () => {
    ['', 'You sent', 'Alice', 'Jan 3 at 25:00', '13:00 pm', 'Feb 30 at 1:00 PM'].forEach((s) =>
      expect(parseSeparatorTimestamp(s, now)).toBeNull(),
    );
  });
});

describe('message identity', () => {
  it('normalizes text', () => {
    expect(normalizeText('  hi \n  there ')).toBe('hi there');
    expect(normalizeText('é')).toBe('é');
  });

  it('hash64 is stable, 16 hex chars, and input-sensitive', () => {
    expect(hash64('abc')).toMatch(/^[0-9a-f]{16}$/);
    expect(hash64('abc')).toBe(hash64('abc'));
    expect(hash64('abc')).not.toBe(hash64('abd'));
  });

  it('messageKey changes with every identity field', () => {
    const base = { threadId: '1', anchor: 't1', position: 0, text: 'hi', hasAttachment: false };
    const k = messageKey(base);
    expect(messageKey({ ...base })).toBe(k);
    expect(messageKey({ ...base, threadId: '2' })).not.toBe(k);
    expect(messageKey({ ...base, anchor: 't2' })).not.toBe(k);
    expect(messageKey({ ...base, position: 1 })).not.toBe(k);
    expect(messageKey({ ...base, text: 'hi!' })).not.toBe(k);
    expect(messageKey({ ...base, hasAttachment: true })).not.toBe(k);
  });

  it('groupAnchor prefers the parsed timestamp', () => {
    expect(groupAnchor(5, 'Today')).toBe('t5');
    expect(groupAnchor(null, 'weird label')).toBe('lweird label');
  });
});

const sig = (me: boolean): AuthorshipSignals => ({
  outgoingMarker: me,
  youLabel: me,
  alignedEnd: me,
  incomingSender: !me,
  unsent: false,
});
const msg = (text: string, me = true, extra: Partial<ThreadToken> = {}): ThreadToken =>
  ({
    kind: 'message',
    text,
    hasAttachment: false,
    unsent: false,
    signals: sig(me),
    ...extra,
  }) as ThreadToken;
const sepTok = (label: string): ThreadToken => ({ kind: 'separator', label });

describe('mergeWindows', () => {
  it('starts with the first window', () => {
    const w = [sepTok('a'), msg('1')];
    expect(mergeWindows([], w)).toEqual({ merged: w, overlap: 0 });
  });

  it('drops the overlap between consecutive windows', () => {
    const acc = [sepTok('a'), msg('1'), msg('2'), msg('3')];
    const win = [msg('2'), msg('3'), sepTok('b'), msg('4')];
    const { merged, overlap } = mergeWindows(acc, win);
    expect(overlap).toBe(2);
    expect(merged.map((t) => (t.kind === 'separator' ? t.label : t.text))).toEqual([
      'a',
      '1',
      '2',
      '3',
      'b',
      '4',
    ]);
  });

  it('handles a non-virtualized list (window identical to everything read)', () => {
    const all = [sepTok('a'), msg('1'), msg('1'), msg('2')];
    expect(mergeWindows(all, all).merged).toHaveLength(4);
  });

  it('keeps repeated identical messages that are not overlap', () => {
    const acc = [sepTok('a'), msg('ok')];
    const win = [msg('ok'), msg('ok')];
    // Largest overlap is 1: the new window adds exactly one more "ok".
    expect(mergeWindows(acc, win).merged).toHaveLength(3);
  });

  it('reports a gap when nothing lines up', () => {
    const { merged, overlap } = mergeWindows([sepTok('a'), msg('1')], [sepTok('z'), msg('9')]);
    expect(overlap).toBe(0);
    expect(merged).toHaveLength(4);
  });
});

describe('buildRecords', () => {
  const now = new Date(2026, 11, 5, 15, 0).getTime();

  it('assigns group timestamps, positions, authorship and keys', () => {
    const recs = buildRecords(
      't1',
      [
        msg('before any divider'),
        sepTok('Today at 9:00 AM'),
        msg('mine'),
        msg('theirs', false),
        msg('photo', true, { hasAttachment: true }),
        sepTok('Today at 1:00 PM'),
        msg('mine'),
        msg('You unsent a message', true, { unsent: true }),
      ],
      now,
    );
    expect(recs.map((r) => [r.text, r.position, r.author])).toEqual([
      ['before any divider', 0, 'me'],
      ['mine', 0, 'me'],
      ['theirs', 1, 'them'],
      ['photo', 2, 'me'],
      ['mine', 0, 'me'],
      ['You unsent a message', 1, 'unknown'],
    ]);
    expect(recs[0].timestamp).toBeNull();
    expect(recs[1].timestamp).toBe(new Date(2026, 11, 5, 9, 0).getTime());
    expect(recs[4].timestamp).toBe(new Date(2026, 11, 5, 13, 0).getTime());
    expect(recs[3].hasAttachment).toBe(true);
    // Same text in different groups → different keys.
    expect(recs[1].key).not.toBe(recs[4].key);
    expect(new Set(recs.map((r) => r.key)).size).toBe(recs.length);
  });

  it('gives the same keys when the same thread is read again', () => {
    const toks = [sepTok('Mon 3:42 PM'), msg('a'), msg('a'), msg('b')];
    const k1 = buildRecords('t', toks, now).map((r) => r.key);
    const k2 = buildRecords('t', [...toks], now).map((r) => r.key);
    expect(k1).toEqual(k2);
  });

  it('keeps keys of earlier rows when a later row becomes a placeholder', () => {
    const before = buildRecords('t', [sepTok('Mon 3:42 PM'), msg('a'), msg('b')], now);
    const after = buildRecords(
      't',
      [sepTok('Mon 3:42 PM'), msg('a'), msg('You unsent a message', true, { unsent: true })],
      now,
    );
    expect(after[0].key).toBe(before[0].key);
    expect(after[1].key).not.toBe(before[1].key);
  });
});

describe('safeAvatarUrl', () => {
  it('accepts profile pictures from Facebook’s CDN', () => {
    const url = 'https://scontent.xx.fbcdn.net/v/t1.6435-1/pic.jpg?x=1';
    expect(safeAvatarUrl(url)).toBe(url);
    expect(safeAvatarUrl(`  ${url} `)).toBe(url);
  });

  it('rejects other hosts, insecure links, emoji and interface artwork', () => {
    [
      null,
      '',
      'http://scontent.xx.fbcdn.net/pic.jpg',
      'https://evil.example/pic.jpg',
      'https://fbcdn.net.evil.example/pic.jpg',
      'data:image/png;base64,AAAA',
      'blob:https://www.facebook.com/abc',
      'https://static.xx.fbcdn.net/images/emoji.php/v9/t/1/16/1f600.png',
      'https://static.xx.fbcdn.net/rsrc.php/v3/y/icon.png',
    ].forEach((u) => expect(safeAvatarUrl(u)).toBeNull());
  });
});
