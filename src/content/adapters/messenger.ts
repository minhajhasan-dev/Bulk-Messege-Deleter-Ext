/* Messenger adapter — the ONLY place that knows Messenger's DOM.
 *
 * Every selector below is a best guess written without access to the live page. Each is marked
 * `TODO verify` until checked against facebook.com/messages and messenger.com with Debug mode on.
 * Rules this file follows:
 *  - Prefer role / aria-* / href structure over generated class names (those change constantly).
 *  - Fail soft: a missing selector is logged and returned in `misses`; functions never throw.
 *  - Re-query the DOM after every await; never hold element references across a re-render.
 */

import {
  failure,
  type AdapterResult,
  type ConversationRecord,
  type ProbeReport,
} from '../../extension/shared/protocol';
import { dump, newTracker, recordMiss, type Tracker } from '../debug';
import { isMessengerUrl, parseListAge, parseThreadIdFromHref, threadKey } from '../parse';

/** One DOM-matching rule. `label`, when set, must also match the element's aria-label or text. */
export type SelectorSpec = { css: string; label?: RegExp };

export const SELECTORS = {
  // ── chats list ────────────────────────────────────────────────────────────────────────────
  /** Container of the chats list (the left column). TODO verify */
  conversationList: {
    css: '[role="navigation"] [aria-label="Chats"], [aria-label="Chats"][role="grid"], [role="navigation"] [role="grid"]',
  },
  /** One chat entry inside the list. TODO verify */
  conversationRow: { css: '[role="row"], [role="listitem"]' },
  /** Link in a row whose href carries the thread id (/messages/t/<id>, /e2ee/t/<id>). TODO verify */
  conversationLink: {
    css: 'a[href*="/messages/t/"], a[href*="/messages/e2ee/t/"], a[href^="/t/"], a[href^="/e2ee/t/"], a[href*="messenger.com/t/"], a[href*="messenger.com/e2ee/t/"]',
  },
  /** Display name inside a row: the first auto-direction text span. TODO verify */
  conversationName: { css: 'span[dir="auto"]' },
  /** Short text spans in a row; the age label ("3h", "Mon", "Jan 3") is one of them. TODO verify */
  conversationMeta: { css: 'span, abbr' },
  /** Last-message preview that says an attachment was sent. Text-based, English only. TODO verify */
  conversationAttachmentPreview: {
    css: 'span[dir="auto"], span',
    label:
      /\bsent (?:a|an|\d+) (?:photos?|videos?|attachments?|gifs?|stickers?|voice messages?|audio|files?|links?)\b/i,
  },
  /** Unread indicator inside a row. TODO verify */
  conversationUnread: { css: '[aria-label*="unread" i], [aria-label="Mark as read"]' },

  // ── page state ────────────────────────────────────────────────────────────────────────────
  /** Login form shown when logged out. TODO verify */
  loginWall: { css: 'form[action*="login"], input[name="email"], input[name="pass"]' },
  /** Rate-limit / checkpoint dialogs. Text-based, English only. TODO verify */
  blockingDialog: {
    css: '[role="dialog"], [role="alertdialog"]',
    label:
      /temporarily blocked|try again later|going too fast|limit how often|confirm your identity|checkpoint/i,
  },
} as const satisfies Record<string, SelectorSpec>;

export type SelectorKey = keyof typeof SELECTORS;

export type AdapterContext = {
  debug: boolean;
  /** Checked between every action; true once the side panel sent `abort`. */
  isAborted: () => boolean;
  /** Randomized 400–1200 ms pause; resolves false if aborted while waiting. */
  pause: () => Promise<boolean>;
};

// ── query helpers (all lookups go through these) ────────────────────────────────────────────

function labelOf(el: Element): string {
  return (el.getAttribute('aria-label') ?? el.textContent ?? '').trim();
}

function select(t: Tracker, key: SelectorKey, root: ParentNode): Element[] {
  const spec: SelectorSpec = SELECTORS[key];
  let els: Element[] = [];
  try {
    els = Array.from(root.querySelectorAll(spec.css));
  } catch {
    // An invalid selector string is a bug in SELECTORS; treat it as a miss, don't throw.
    els = [];
  }
  const { label } = spec;
  if (label) els = els.filter((el) => label.test(labelOf(el)));
  t.hits.set(key, (t.hits.get(key) ?? 0) + els.length);
  if (t.debug && els.length) t.matched.push(...els.slice(0, 20));
  return els;
}

/** All matches for a selector that is expected to exist; records a miss when none match. */
function qa(t: Tracker, key: SelectorKey, root: ParentNode = document): Element[] {
  const els = select(t, key, root);
  if (els.length === 0) recordMiss(t, key);
  return els;
}

/** First match for an expected selector, or null (miss recorded). */
function q(t: Tracker, key: SelectorKey, root: ParentNode = document): Element | null {
  return qa(t, key, root)[0] ?? null;
}

/** Presence check for things that are normally absent (dialogs, badges): no miss recorded. */
function has(t: Tracker, key: SelectorKey, root: ParentNode = document): boolean {
  return select(t, key, root).length > 0;
}

function textOf(el: Element | null): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** Nearest ancestor (or self) that actually scrolls vertically. Structural, not a selector. */
function scrollableAncestor(el: Element | null): HTMLElement | null {
  let node: Element | null = el;
  while (node && node !== document.documentElement) {
    if (node instanceof HTMLElement) {
      const { overflowY } = getComputedStyle(node);
      if (/(auto|scroll|overlay)/.test(overflowY) && node.scrollHeight > node.clientHeight + 4) {
        return node;
      }
    }
    node = node.parentElement;
  }
  return null;
}

/** Common page checks before any work. Returns a failure, or null when the page is usable. */
function checkPage(t: Tracker): AdapterResult<never> | null {
  if (!isMessengerUrl(window.location.href)) {
    return failure('not-messenger', 'Open facebook.com/messages or messenger.com in this tab.');
  }
  if (has(t, 'loginWall')) return failure('not-logged-in', 'Log in to Messenger first.');
  if (has(t, 'blockingDialog')) {
    return failure('blocked', 'Messenger is showing a rate-limit or checkpoint dialog.');
  }
  return null;
}

// ── read path: chats list ───────────────────────────────────────────────────────────────────

/** Parse one row element into a record, or null if it has no thread link. */
function rowLink(row: Element): Element | null {
  const { css } = SELECTORS.conversationLink;
  return row.matches(css) ? row : row.querySelector(css);
}

function readConversationRow(t: Tracker, row: Element, now: number): ConversationRecord | null {
  const link = rowLink(row);
  if (!link) recordMiss(t, 'conversationLink');
  const href = link?.getAttribute('href') ?? '';
  const ref = href ? parseThreadIdFromHref(href) : null;
  if (!ref) return null;

  const nameEl = q(t, 'conversationName', row);
  const name = textOf(nameEl) || (link?.getAttribute('aria-label') ?? '').trim();
  if (!name) recordMiss(t, 'conversationName');

  // The age label is the first leaf text in the row (other than the name) that parses as an age.
  const age = select(t, 'conversationMeta', row)
    .filter((el) => el !== nameEl && el.children.length === 0)
    .map((el) => textOf(el).replace(/^[·•\s]+|[·•\s]+$/g, ''))
    .filter((txt) => txt && txt !== name)
    .map((txt) => ({ txt, ts: parseListAge(txt, now) }))
    .find((a) => a.ts !== null);
  if (!age) recordMiss(t, 'conversationMeta');

  return {
    threadId: threadKey(ref),
    href: new URL(href, window.location.origin).href,
    name: name || '(unknown)',
    lastActivityTs: age?.ts ?? null,
    lastActivityLabel: age?.txt ?? '',
    hasAttachment: has(t, 'conversationAttachmentPreview', row),
    unread: has(t, 'conversationUnread', row),
  };
}

/** Rows currently in the DOM, re-queried on every call (the list is virtualized). */
function currentRows(t: Tracker): { root: ParentNode; rows: Element[] } {
  const root = q(t, 'conversationList') ?? document;
  let rows = select(t, 'conversationRow', root).filter((r) => rowLink(r) !== null);
  // Fallback: no row wrapper matched, so treat each thread link as its own row.
  if (rows.length === 0) {
    recordMiss(t, 'conversationRow');
    rows = select(t, 'conversationLink', root);
  }
  return { root, rows };
}

/** Wait up to `ms` for `snapshot()` to return something different from `before`. */
async function waitForChange(
  ctx: AdapterContext,
  snapshot: () => string,
  before: string,
  ms: number,
): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (ctx.isAborted()) return false;
    if (snapshot() !== before) return true;
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => {
      setTimeout(r, 150);
    });
  }
  return false;
}

/**
 * Enumerate conversations, scrolling the chats list to paginate. Records are accumulated across
 * scroll positions (rows unmount as they leave the viewport) and de-duplicated by thread id.
 * Returns partial results on misses or abort rather than failing.
 */
export async function listConversations(
  ctx: AdapterContext,
  opts: { maxConversations: number; maxScrolls: number },
): Promise<AdapterResult<ConversationRecord[]>> {
  const t = newTracker('listConversations', ctx.debug);
  try {
    const bad = checkPage(t);
    if (bad) {
      dump(t, bad);
      return { ...bad, misses: t.misses };
    }

    const found = new Map<string, ConversationRecord>();
    const now = Date.now();
    let stale = 0;

    for (let i = 0; i <= opts.maxScrolls && found.size < opts.maxConversations; i += 1) {
      const { rows } = currentRows(t);
      const sizeBefore = found.size;
      rows.forEach((row) => {
        const rec = readConversationRow(t, row, now);
        if (rec && !found.has(rec.threadId) && found.size < opts.maxConversations) {
          found.set(rec.threadId, rec);
        }
      });

      if (found.size >= opts.maxConversations || i === opts.maxScrolls || ctx.isAborted()) break;
      stale = found.size === sizeBefore ? stale + 1 : 0;
      if (stale >= 2) break; // two scrolls without anything new: end of list

      // Scroll the list's own scroller to the bottom to load more, then wait for new rows.
      const lastRow = rows[rows.length - 1] ?? null;
      const scroller = scrollableAncestor(lastRow);
      if (!scroller) {
        // Rows were found but nothing around them scrolls: pagination stops here.
        recordMiss(t, 'conversationList:scroller');
        break;
      }
      scroller.scrollTop = scroller.scrollHeight;
      // Fingerprint of the list's tail; changes when new rows load.
      const lastHref = () => {
        const r = currentRows(t).rows;
        const tail = r[r.length - 1];
        return `${r.length}:${(tail && rowLink(tail)?.getAttribute('href')) ?? ''}`;
      };
      const before = lastHref();
      // eslint-disable-next-line no-await-in-loop
      if (!(await ctx.pause())) break;
      // eslint-disable-next-line no-await-in-loop
      await waitForChange(ctx, lastHref, before, 2500);
    }

    const result = { ok: true as const, data: Array.from(found.values()), misses: t.misses };
    dump(t, result.data);
    return result;
  } catch (e) {
    const res = failure('unexpected', String((e as Error)?.message ?? e), t.misses);
    dump(t, res);
    return res;
  }
}

// ── probe ───────────────────────────────────────────────────────────────────────────────────

/** Run every selector against the whole page and report match counts. Takes no action. */
export function probe(ctx: AdapterContext): AdapterResult<ProbeReport> {
  const t = newTracker('probe', ctx.debug);
  try {
    (Object.keys(SELECTORS) as SelectorKey[]).forEach((key) => {
      select(t, key, document);
    });
    const data: ProbeReport = {
      url: window.location.href,
      isMessenger: isMessengerUrl(window.location.href),
      hits: Object.fromEntries(t.hits),
    };
    dump(t, data);
    return { ok: true, data, misses: t.misses };
  } catch (e) {
    return failure('unexpected', String((e as Error)?.message ?? e), t.misses);
  }
}
