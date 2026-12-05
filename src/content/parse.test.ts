import { describe, it, expect } from 'vitest';
import { isMessengerUrl, parseListAge, parseThreadIdFromHref, threadKey } from './parse';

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
