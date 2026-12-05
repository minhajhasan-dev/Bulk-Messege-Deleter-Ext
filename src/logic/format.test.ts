import { describe, it, expect } from 'vitest';
import { AVATAR_TINTS, formatRelative, formatWindow, initials, tintFor } from './format';

describe('formatRelative', () => {
  const now = new Date(2026, 11, 5, 15, 0).getTime();
  it('describes recent times in plain words', () => {
    expect(formatRelative(now - 10_000, now)).toBe('just now');
    expect(formatRelative(now - 5 * 60_000, now)).toBe('5 min ago');
    expect(formatRelative(now - 3 * 3_600_000, now)).toBe('3 h ago');
    expect(formatRelative(new Date(2026, 11, 4, 23, 0).getTime(), now)).toBe('Yesterday');
  });
  it('uses a weekday within a week and a date beyond that', () => {
    const wd = formatRelative(new Date(2026, 11, 2, 9, 0).getTime(), now);
    expect(wd).toBe(new Date(2026, 11, 2).toLocaleDateString(undefined, { weekday: 'short' }));
    const older = formatRelative(new Date(2026, 2, 4).getTime(), now);
    expect(older).not.toMatch(/2026/);
    const lastYear = formatRelative(new Date(2024, 2, 4).getTime(), now);
    expect(lastYear).toMatch(/2024/);
  });
});

describe('initials / tintFor / formatWindow', () => {
  it('takes first and last initials', () => {
    expect(initials('Alice Johnson')).toBe('AJ');
    expect(initials('  bob  ')).toBe('B');
    expect(initials('Mary Anne Smith')).toBe('MS');
    expect(initials('')).toBe('?');
  });
  it('gives a stable tint from the palette', () => {
    expect(tintFor('Alice')).toBe(tintFor('Alice'));
    expect(AVATAR_TINTS).toContain(tintFor('Bob'));
  });
  it('formats a time window', () => {
    expect(formatWindow(480, 1080)).toBe('08:00–18:00');
    expect(formatWindow(1200, 360)).toBe('20:00–06:00');
  });
});
