/* Small display helpers. Pure, so they can be tested. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function startOfDay(ts: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** "just now", "5 min ago", "3 h ago", "Yesterday", "Mon", "Mar 4", "Mar 4, 2023". */
export function formatRelative(ts: number, now: number = Date.now()): string {
  const diff = now - ts;
  if (diff < MINUTE) return 'just now';
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} min ago`;
  const days = Math.round((startOfDay(now) - startOfDay(ts)) / DAY);
  if (days === 0) return `${Math.floor(diff / HOUR)} h ago`;
  if (days === 1) return 'Yesterday';
  const d = new Date(ts);
  if (days < 7) return d.toLocaleDateString(undefined, { weekday: 'short' });
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

/** Up to two initials from a display name: "Alice Johnson" → "AJ". */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = Array.from(parts[0])[0] ?? '';
  const last = parts.length > 1 ? (Array.from(parts[parts.length - 1])[0] ?? '') : '';
  return (first + last).toUpperCase();
}

/** Muted avatar tints; the same name always gets the same one. */
export const AVATAR_TINTS = [
  'bg-[#E4ECF7] text-[#2B4A73]',
  'bg-[#E7F1EE] text-[#1F5C4D]',
  'bg-[#F3EAF6] text-[#5E3470]',
  'bg-[#F7EEE3] text-[#6E4A1F]',
  'bg-[#EAF0F3] text-[#34505E]',
  'bg-[#F6E9EC] text-[#7A2E43]',
] as const;

export function tintFor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i += 1) h = (h * 31 + name.charCodeAt(i)) % 1_000_003;
  return AVATAR_TINTS[h % AVATAR_TINTS.length];
}

/** "08:00–18:00" from minutes since midnight. */
export function formatWindow(startMinutes: number, endMinutes: number): string {
  const fmt = (m: number) =>
    `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  return `${fmt(startMinutes)}–${fmt(endMinutes)}`;
}
