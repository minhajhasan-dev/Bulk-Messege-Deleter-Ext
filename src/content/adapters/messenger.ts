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
  type AccountInfo,
  type ConversationRecord,
  type DeleteOutcome,
  type DeleteTarget,
  type ExtractReport,
  type ProbeReport,
} from '../../extension/shared/protocol';
import { classifyAuthorship, type AuthorshipSignals } from '../../logic/authorship';
import { dump, newTracker, recordMiss, type Tracker } from '../debug';
import {
  buildRecords,
  isMessengerUrl,
  mergeWindows,
  normalizeText,
  parseListAge,
  parseSeparatorTimestamp,
  parseThreadIdFromHref,
  safeAvatarUrl,
  threadKey,
  type ThreadToken,
} from '../parse';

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
  /** Profile picture inside a chat row: an <img>, or an SVG <image> in newer layouts. TODO verify */
  conversationAvatar: { css: 'img, image' },
  /** Unread indicator inside a row. TODO verify */
  conversationUnread: { css: '[aria-label*="unread" i], [aria-label="Mark as read"]' },

  // ── open thread ───────────────────────────────────────────────────────────────────────────
  /** Scrollable message list of the open conversation. TODO verify */
  messagePane: {
    css: '[role="main"] [role="grid"], [role="main"] [aria-label^="Messages in conversation" i]',
  },
  /** One row of the thread: a message, a timestamp divider, or something else. TODO verify */
  messageRow: { css: '[role="row"]' },
  /** Timestamp divider between message groups ("Today at 3:42 PM"). TODO verify */
  timeSeparator: {
    css: 'h4, [role="heading"]',
    label:
      /\d{1,2}:\d{2}|^(today|yesterday)\b|^(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b|^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d|^\d{1,2} (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|^\d{1,2}\/\d{1,2}\//i,
  },
  /** Text inside a message bubble. TODO verify */
  messageText: { css: 'div[dir="auto"], span[dir="auto"]' },
  /** Photo / video / audio / file inside a bubble (not avatars). TODO verify */
  messageAttachment: {
    css: 'img[alt]:not([alt=""]):not([height="28"]):not([height="32"]), video, audio, a[download], a[href*="/attachment"], a[href*="cdn.fbsbx.com"]',
  },
  /** Any marker Messenger puts only on your own messages. TODO verify */
  outgoingMarker: { css: '[aria-label^="You sent" i], [data-testid*="outgoing" i]' },
  /** Screen-reader heading attributing the row to you ("You sent"). TODO verify */
  youSentLabel: { css: 'h5, h6, span', label: /^you sent$/i },
  /** Screen-reader heading naming another sender ("Alex sent"). TODO verify */
  otherSentLabel: { css: 'h5, h6, span', label: /^(?!you sent$).{1,80} sent$/i },
  /** "You unsent a message" placeholder left after unsending. TODO verify */
  unsentPlaceholder: { css: 'div[dir="auto"], span', label: /^you unsent a message$/i },

  // ── actions ───────────────────────────────────────────────────────────────────────────────
  /** "More" (…) button shown when hovering a message. TODO verify */
  moreButton: { css: '[aria-label="More"], [aria-label="More actions" i]' },
  /** Popup menu opened by the More button. TODO verify */
  actionMenu: { css: '[role="menu"]' },
  /** Menu item that unsends / removes the message. TODO verify */
  menuItemRemove: { css: '[role="menuitem"]', label: /^(unsend|remove)$/i },
  /** Dialog asking who to remove the message for. TODO verify */
  removeDialog: { css: '[role="dialog"]' },
  /** "Unsend for everyone" option: only offered for your own messages. TODO verify */
  unsendForEveryone: {
    css: '[role="radio"], label, [role="button"], span',
    label: /^unsend for everyone$/i,
  },
  /** Dialog confirm button ("Remove" / "Unsend"). TODO verify */
  confirmButton: { css: '[role="button"], button', label: /^(remove|unsend)$/i },
  /** Dialog cancel / close button. TODO verify */
  cancelButton: { css: '[role="button"], button', label: /^(cancel|close)$/i },

  // ── page state ────────────────────────────────────────────────────────────────────────────
  /** Your own profile picture in the top bar (facebook.com) or settings button (messenger.com). TODO verify */
  accountAvatar: {
    css: '[aria-label="Your profile" i] image, [aria-label="Your profile" i] img, [aria-label="Account controls and settings" i] image, [aria-label^="Settings, help and more" i] image, [aria-label^="Settings, help and more" i] img',
  },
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
  if (document.visibilityState === 'hidden') {
    // Hidden tabs stop rendering and throttle timers; scrolling and menus would not work.
    return failure('tab-hidden', 'Keep the Messenger tab visible while the extension works.');
  }
  if (has(t, 'loginWall')) return failure('not-logged-in', 'Log in to Messenger first.');
  if (has(t, 'blockingDialog')) {
    return failure('blocked', 'Messenger is showing a rate-limit or checkpoint dialog.');
  }
  return null;
}

// ── read path: chats list ───────────────────────────────────────────────────────────────────

/** First usable picture URL among `els` (img src, or SVG image href / xlink:href). */
function avatarOf(els: Element[]): string | null {
  for (let i = 0; i < els.length; i += 1) {
    const el = els[i];
    const url = safeAvatarUrl(
      el.getAttribute('src') ??
        el.getAttribute('href') ??
        el.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ??
        el.getAttribute('xlink:href'),
    );
    if (url) return url;
  }
  return null;
}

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
    avatarUrl: avatarOf(select(t, 'conversationAvatar', row)),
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

/** Fingerprint of the chats list's mounted rows; changes when rows load or the window moves. */
function listSnapshot(t: Tracker): string {
  const { rows } = currentRows(t);
  const href = (row: Element | undefined) => (row && rowLink(row)?.getAttribute('href')) ?? '';
  return `${rows.length}:${href(rows[0])}:${href(rows[rows.length - 1])}`;
}

/** Scroll the chats list to its top and wait for the first rows to mount again. */
async function scrollListToTop(ctx: AdapterContext, t: Tracker): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    const scroller = scrollableAncestor(currentRows(t).rows[0] ?? null);
    if (!scroller || scroller.scrollTop === 0) return;
    const before = listSnapshot(t);
    scroller.scrollTop = 0;
    // eslint-disable-next-line no-await-in-loop
    if (!(await ctx.pause())) return;
    // eslint-disable-next-line no-await-in-loop
    await waitForChange(ctx, () => listSnapshot(t), before, 2500);
  }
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

    // Always start from the top: Reload / Load more must return the first chats, not whatever
    // part of the (virtualized) list happens to be mounted where it was last scrolled.
    await scrollListToTop(ctx, t);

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
      const before = listSnapshot(t);
      // eslint-disable-next-line no-await-in-loop
      if (!(await ctx.pause())) break;
      // eslint-disable-next-line no-await-in-loop
      await waitForChange(ctx, () => listSnapshot(t), before, 2500);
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

// ── read path: open thread ──────────────────────────────────────────────────────────────────

/** Thread key of the conversation currently open in the tab, from the URL. */
function openThreadKey(): string | null {
  const ref = parseThreadIdFromHref(window.location.pathname);
  return ref ? threadKey(ref) : null;
}

function paneOf(t: Tracker): Element | null {
  return q(t, 'messagePane');
}

/** Outermost message rows only (rows can nest). */
function messageRows(t: Tracker, pane: Element): Element[] {
  const rows = qa(t, 'messageRow', pane);
  return rows.filter((r) => !rows.some((o) => o !== r && o.contains(r)));
}

/** Bubble sits right of the pane's centre (true), left (false), or can't tell (null). */
function alignment(el: Element | null, paneRect: DOMRect): boolean | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (!r.width || !paneRect.width) return null;
  const offset = r.left + r.width / 2 - (paneRect.left + paneRect.width / 2);
  const tolerance = paneRect.width * 0.05;
  if (offset > tolerance) return true;
  if (offset < -tolerance) return false;
  return null;
}

/** Read one row into a token, or null for rows that are neither message nor divider. */
function readRow(t: Tracker, row: Element, paneRect: DOMRect): ThreadToken | null {
  const sep = select(t, 'timeSeparator', row)[0];
  if (sep) return { kind: 'separator', label: textOf(sep) };

  const textEls = select(t, 'messageText', row).filter(
    (el) => !el.querySelector(SELECTORS.messageText.css),
  );
  const unsent = has(t, 'unsentPlaceholder', row);
  const attachments = select(t, 'messageAttachment', row);
  const text = normalizeText(textEls.map((el) => el.textContent ?? '').join(' '));
  if (!text && attachments.length === 0 && !unsent) return null;

  const signals: AuthorshipSignals = {
    outgoingMarker: has(t, 'outgoingMarker', row),
    youLabel: has(t, 'youSentLabel', row),
    incomingSender: has(t, 'otherSentLabel', row),
    alignedEnd: alignment(textEls[0] ?? attachments[0] ?? null, paneRect),
    unsent,
  };
  return { kind: 'message', text, hasAttachment: attachments.length > 0, unsent, signals };
}

type WindowRow = { token: ThreadToken; row: Element };

/**
 * Tokens for the rows mounted right now, top to bottom. The element references are only used
 * synchronously by the caller, before the next await; never keep them across a pause.
 */
function readWindow(t: Tracker): WindowRow[] {
  const pane = paneOf(t);
  if (!pane) return [];
  const paneRect = pane.getBoundingClientRect();
  return messageRows(t, pane)
    .map((row) => ({ row, token: readRow(t, row, paneRect) }))
    .filter((w): w is WindowRow => w.token !== null);
}

function threadScroller(t: Tracker): HTMLElement | null {
  const pane = paneOf(t);
  if (!pane) return null;
  const firstRow = select(t, 'messageRow', pane)[0] ?? null;
  return scrollableAncestor(firstRow) ?? scrollableAncestor(pane);
}

function tokenSig(tok: ThreadToken | undefined): string {
  if (!tok) return '';
  return tok.kind === 'separator' ? `s:${tok.label}` : `m:${tok.text}:${tok.unsent}`;
}

function threadSnapshot(t: Tracker): string {
  const win = readWindow(t);
  return `${win.length}|${tokenSig(win[0]?.token)}|${tokenSig(win[win.length - 1]?.token)}`;
}

/** Scroll the thread by `delta` px (negative = up) and wait for rows to settle. */
async function scrollThread(ctx: AdapterContext, t: Tracker, delta: number): Promise<boolean> {
  const scroller = threadScroller(t);
  if (!scroller) return false;
  const before = threadSnapshot(t);
  const target = Math.max(0, scroller.scrollTop + delta);
  if (target === scroller.scrollTop) {
    // Already at the edge: nudge so infinite-scroll listeners still fire.
    scroller.dispatchEvent(new Event('scroll'));
  } else {
    scroller.scrollTop = target;
  }
  if (!(await ctx.pause())) return false;
  return waitForChange(ctx, () => threadSnapshot(t), before, 1500);
}

/**
 * Load older history by scrolling to the top until a group older than `stopBeforeTs` is
 * mounted, the start of the conversation is reached (no growth twice), or `maxScrolls` runs out.
 */
async function loadHistory(
  ctx: AdapterContext,
  t: Tracker,
  stopBeforeTs: number | null,
  maxScrolls: number,
): Promise<{ complete: boolean }> {
  let stale = 0;
  for (let i = 0; i < maxScrolls; i += 1) {
    if (ctx.isAborted()) return { complete: false };
    const now = Date.now();
    const firstSep = readWindow(t).find((w) => w.token.kind === 'separator')?.token;
    const firstTs =
      firstSep?.kind === 'separator' ? parseSeparatorTimestamp(firstSep.label, now) : null;
    if (stopBeforeTs !== null && firstTs !== null && firstTs < stopBeforeTs) {
      return { complete: true };
    }
    const scroller = threadScroller(t);
    if (!scroller) return { complete: true }; // nothing scrolls: the whole thread is mounted
    // eslint-disable-next-line no-await-in-loop
    const changed = await scrollThread(ctx, t, -scroller.scrollTop - 1);
    stale = changed ? 0 : stale + 1;
    if (stale >= 2) return { complete: true };
  }
  return { complete: false };
}

/** From the top, walk down window by window and merge everything into one token sequence. */
async function walkDown(ctx: AdapterContext, t: Tracker, maxWindows: number) {
  let acc: ThreadToken[] = [];
  for (let i = 0; i < maxWindows; i += 1) {
    const win = readWindow(t).map((w) => w.token);
    const { merged, overlap } = mergeWindows(acc, win);
    if (acc.length && win.length && overlap === 0) recordMiss(t, 'messagePane:gap');
    acc = merged;
    const scroller = threadScroller(t);
    if (!scroller || ctx.isAborted()) break;
    if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) break;
    // eslint-disable-next-line no-await-in-loop
    await scrollThread(ctx, t, Math.max(100, Math.floor(scroller.clientHeight * 0.7)));
  }
  return acc;
}

/** Wait up to `ms` for `check()` to return non-null, re-running it on each poll. */
async function waitFor<T>(
  ctx: AdapterContext,
  check: () => T | null,
  ms: number,
): Promise<T | null> {
  const until = Date.now() + ms;
  for (;;) {
    const v = check();
    if (v !== null || Date.now() >= until || ctx.isAborted()) return v;
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => {
      setTimeout(r, 150);
    });
  }
}

function threadPrecheck(t: Tracker, threadId: string): AdapterResult<never> | null {
  const bad = checkPage(t);
  if (bad) return bad;
  if (openThreadKey() !== threadId) {
    return failure('pane-not-found', 'That conversation is not open in the tab.');
  }
  if (!paneOf(t)) return failure('pane-not-found', 'Could not find the message list.', t.misses);
  return null;
}

function finish<T>(t: Tracker, res: AdapterResult<T>): AdapterResult<T> {
  const out = { ...res, misses: t.misses };
  dump(t, out);
  return out;
}

function crash(t: Tracker, e: unknown): AdapterResult<never> {
  return finish(t, failure('unexpected', String((e as Error)?.message ?? e)));
}

/**
 * Open a conversation by clicking its link in the chats list. Returns `target-not-found` when
 * the chat is not mounted in the list; the side panel then navigates the tab to its URL.
 */
export async function openConversation(
  ctx: AdapterContext,
  threadId: string,
): Promise<AdapterResult<{ threadId: string }>> {
  const t = newTracker('openConversation', ctx.debug);
  try {
    const bad = checkPage(t);
    if (bad) return finish(t, bad);
    const isOpen = () => (openThreadKey() === threadId && paneOf(t) ? true : null);
    // The tab may already be on this chat's URL while Messenger is still drawing it.
    if (!isOpen() && openThreadKey() === threadId) await waitFor(ctx, isOpen, 10_000);
    if (!isOpen()) {
      const link = currentRows(t)
        .rows.map((row) => rowLink(row))
        .find((a) => {
          const ref = a ? parseThreadIdFromHref(a.getAttribute('href') ?? '') : null;
          return ref !== null && threadKey(ref) === threadId;
        });
      if (!(link instanceof HTMLElement)) {
        return finish(t, failure('target-not-found', 'Chat is not in the loaded chats list.'));
      }
      if (!(await ctx.pause())) return finish(t, failure('aborted', 'Aborted.'));
      link.click();
      if (!(await waitFor(ctx, isOpen, 10_000))) {
        return finish(t, failure('pane-not-found', 'The conversation did not open.'));
      }
    }
    // Let the first messages mount.
    await waitFor(ctx, () => (readWindow(t).length > 0 ? true : null), 5000);
    return finish(t, { ok: true, data: { threadId }, misses: [] });
  } catch (e) {
    return crash(t, e);
  }
}

/**
 * Extract every message in the open conversation: load history back to `stopBeforeTs`,
 * then read top to bottom. Authorship is classified per message; nothing is filtered here.
 */
export async function extractMessages(
  ctx: AdapterContext,
  threadId: string,
  opts: { stopBeforeTs: number | null; maxScrolls: number },
): Promise<AdapterResult<ExtractReport>> {
  const t = newTracker('extractMessages', ctx.debug);
  try {
    const bad = threadPrecheck(t, threadId);
    if (bad) return finish(t, bad);

    const { complete } = await loadHistory(ctx, t, opts.stopBeforeTs, opts.maxScrolls);
    if (ctx.isAborted()) return finish(t, failure('aborted', 'Aborted.'));
    const tokens = await walkDown(ctx, t, opts.maxScrolls * 4 + 20);
    const messages = buildRecords(threadId, tokens, Date.now());

    // Signals that never matched anything across the whole thread are worth flagging.
    (['timeSeparator', 'messageText', 'youSentLabel', 'outgoingMarker'] as const).forEach((k) => {
      if ((t.hits.get(k) ?? 0) === 0) recordMiss(t, k);
    });

    const stamps = messages.map((m) => m.timestamp).filter((x): x is number => x !== null);
    return finish(t, {
      ok: true,
      data: {
        threadId,
        messages,
        complete,
        oldestTs: stamps.length ? Math.min(...stamps) : null,
      },
      misses: [],
    });
  } catch (e) {
    return crash(t, e);
  }
}

// ── delete path ─────────────────────────────────────────────────────────────────────────────

type Slot = {
  /** Index of the target row in the current window. */
  index: number;
  token: ThreadToken;
  /** Identical own, not-unsent messages in the target's group (as far as read). */
  identical: number;
};

function isIdenticalOwn(tok: ThreadToken, target: DeleteTarget): boolean {
  return (
    tok.kind === 'message' &&
    !tok.unsent &&
    tok.text === target.text &&
    tok.hasAttachment === target.hasAttachment &&
    classifyAuthorship(tok.signals) === 'me'
  );
}

/**
 * Bring the target's group into view and return its slot. Navigation compares the target's
 * group timestamp with the dividers in view; once the divider is found, rows are counted
 * downward (merging windows if the group continues below) to reach `target.position`.
 */
async function locate(
  ctx: AdapterContext,
  t: Tracker,
  target: DeleteTarget,
): Promise<Slot | 'not-found'> {
  const tsOf = (tok: ThreadToken) =>
    tok.kind === 'separator' ? parseSeparatorTimestamp(tok.label, Date.now()) : null;

  // Phase A: scroll until the target's divider is mounted.
  let win = readWindow(t);
  let edgeHits = 0;
  for (let step = 0; ; step += 1) {
    if (step > 80 || ctx.isAborted()) return 'not-found';
    if (win.some((w) => tsOf(w.token) === target.timestamp)) break;
    const stamps = win.map((w) => tsOf(w.token)).filter((x): x is number => x !== null);
    let dir: -1 | 1 = -1; // no divider in view: we are inside a long group, look above
    if (stamps.length && stamps.every((s) => s < target.timestamp)) dir = 1;
    else if (stamps.length && !stamps.every((s) => s > target.timestamp)) return 'not-found';
    const scroller = threadScroller(t);
    if (!scroller) return 'not-found';
    // eslint-disable-next-line no-await-in-loop
    const moved = await scrollThread(ctx, t, dir * Math.floor(scroller.clientHeight * 0.7));
    edgeHits = moved ? 0 : edgeHits + 1;
    if (edgeHits >= 2) return 'not-found';
    win = readWindow(t);
  }

  // Phase B: count rows from the divider down to the target position.
  const sepIdx = win.findIndex((w) => tsOf(w.token) === target.timestamp);
  let acc = win.slice(sepIdx).map((w) => w.token);
  for (let step = 0; step < 20; step += 1) {
    if (ctx.isAborted()) return 'not-found';
    let position = -1;
    let found = -1;
    let identical = 0;
    for (let i = 1; i < acc.length; i += 1) {
      const tok = acc[i];
      if (tok.kind === 'separator') break;
      position += 1;
      if (isIdenticalOwn(tok, target)) identical += 1;
      if (position === target.position) found = i;
    }
    if (found >= 0) {
      const index = win.length - (acc.length - found);
      if (index >= 0 && index < win.length) return { index, token: acc[found], identical };
    }
    const groupEnded = acc.slice(1).some((tok) => tok.kind === 'separator');
    if (found < 0 && groupEnded) return 'not-found';
    const scroller = threadScroller(t);
    if (!scroller) return 'not-found';
    const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
    if (found < 0 && atBottom) return 'not-found';
    // Target is above the window (index < 0) or the group continues below.
    const delta = Math.floor(scroller.clientHeight * 0.4) * (found >= 0 ? -1 : 1);
    // eslint-disable-next-line no-await-in-loop
    await scrollThread(ctx, t, delta);
    win = readWindow(t);
    if (found >= 0) {
      // Scrolled back up: rebuild from the divider again.
      const again = win.findIndex((w) => tsOf(w.token) === target.timestamp);
      if (again < 0) return 'not-found';
      acc = win.slice(again).map((w) => w.token);
    } else {
      acc = mergeWindows(
        acc,
        win.map((w) => w.token),
      ).merged;
    }
  }
  return 'not-found';
}

/**
 * Identical own messages in the target's group as visible in `win`: from the divider above
 * `index` (or the window top) to the next divider (or the window bottom). Used before and
 * after the click with the window unchanged, so both counts cover the same rows.
 */
function groupCountInWindow(win: WindowRow[], index: number, target: DeleteTarget): number {
  let start = index;
  while (start > 0 && win[start - 1].token.kind !== 'separator') start -= 1;
  let end = index;
  while (end + 1 < win.length && win[end + 1].token.kind !== 'separator') end += 1;
  return win.slice(start, end + 1).filter((w) => isIdenticalOwn(w.token, target)).length;
}

/** Re-read the window and return the target row if it is still at `slot.index`. */
function slotRow(t: Tracker, slot: Slot): Element | null {
  const w = readWindow(t)[slot.index];
  if (!w || tokenSig(w.token) !== tokenSig(slot.token)) return null;
  return w.row;
}

function hover(el: Element): void {
  ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'mousemove'].forEach((type) => {
    el.dispatchEvent(
      new MouseEvent(type, { bubbles: type !== 'mouseenter' && type !== 'pointerenter' }),
    );
  });
}

function pressEscape(): void {
  const targets = [document.activeElement, document.body].filter(Boolean) as Element[];
  targets.forEach((el) =>
    el.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }),
    ),
  );
}

/** Close any open menu / dialog without confirming anything. */
async function backOut(ctx: AdapterContext, t: Tracker): Promise<void> {
  const dialog = select(t, 'removeDialog', document)[0];
  const cancel = dialog ? select(t, 'cancelButton', dialog)[0] : undefined;
  if (cancel instanceof HTMLElement) cancel.click();
  else pressEscape();
  await waitFor(
    ctx,
    () =>
      select(t, 'removeDialog', document).length || select(t, 'actionMenu', document).length
        ? null
        : true,
    1500,
  );
  if (select(t, 'actionMenu', document).length) pressEscape();
}

function click(el: Element | null | undefined): boolean {
  if (!(el instanceof HTMLElement)) return false;
  el.click();
  return true;
}

/**
 * Unsend one message (or, in dry mode, walk the whole sequence and back out before the final
 * confirm). Steps: locate → hover → More → Unsend/Remove → dialog → (live) confirm → assert.
 * Each step is separated by a randomized pause, re-reads the DOM, and checks abort and
 * rate-limit dialogs. Ownership is re-checked from the live row and, last, from the dialog.
 */
export async function deleteMessage(
  ctx: AdapterContext,
  mode: 'dry' | 'live',
  target: DeleteTarget,
): Promise<AdapterResult<DeleteOutcome>> {
  const t = newTracker(`deleteMessage(${mode})`, ctx.debug);
  type Result = AdapterResult<DeleteOutcome>;
  const stop = async (error: Parameters<typeof failure>[0], detail: string): Promise<Result> => {
    await backOut(ctx, t);
    return finish(t, failure(error, detail));
  };
  const interrupted = async (): Promise<Result | null> => {
    if (ctx.isAborted()) return stop('aborted', 'Aborted.');
    if (has(t, 'blockingDialog')) return stop('blocked', 'Messenger showed a rate-limit dialog.');
    return null;
  };
  try {
    const bad = threadPrecheck(t, target.threadId);
    if (bad) return finish(t, bad);

    const slot = await locate(ctx, t, target);
    if (slot === 'not-found') {
      return finish(t, failure('target-not-found', 'Message not found in the conversation.'));
    }
    const tok = slot.token;
    if (tok.kind !== 'message') {
      return finish(t, failure('target-not-found', 'Slot is not a message.'));
    }
    if (tok.unsent) {
      return finish(t, {
        ok: true,
        data: {
          key: target.key,
          mode,
          result: 'gone',
          before: slot.identical,
          after: slot.identical,
        },
        misses: [],
      });
    }
    if (tok.text !== target.text || tok.hasAttachment !== target.hasAttachment) {
      return finish(t, failure('target-not-found', 'A different message is in that slot now.'));
    }
    if (classifyAuthorship(tok.signals) !== 'me') {
      return finish(t, failure('not-own', 'Authorship is not clearly yours; skipped.'));
    }

    // 1. hover the message
    let row = slotRow(t, slot);
    if (!row) return finish(t, failure('target-not-found', 'The message moved.'));
    hover(select(t, 'messageText', row)[0] ?? row);
    if (!(await ctx.pause())) return stop('aborted', 'Aborted.');
    const i1 = await interrupted();
    if (i1) return i1;

    // 2. "More" button
    const more = await waitFor(
      ctx,
      () => {
        row = slotRow(t, slot);
        if (row) hover(select(t, 'messageText', row)[0] ?? row);
        return row ? (select(t, 'moreButton', row)[0] ?? null) : null;
      },
      2500,
    );
    if (!click(more)) {
      recordMiss(t, 'moreButton');
      return stop('menu-not-found', 'The message menu button did not appear.');
    }
    if (!(await ctx.pause())) return stop('aborted', 'Aborted.');
    const i2 = await interrupted();
    if (i2) return i2;

    // 3. Unsend / Remove menu item
    const item = await waitFor(
      ctx,
      () => {
        const menu = select(t, 'actionMenu', document)[0];
        return menu ? (select(t, 'menuItemRemove', menu)[0] ?? null) : null;
      },
      2500,
    );
    if (!item) {
      recordMiss(t, 'menuItemRemove');
      return stop('menu-not-found', 'No Unsend/Remove item in the menu.');
    }
    const itemSaysUnsend = /^unsend$/i.test(labelOf(item));
    click(item);
    if (!(await ctx.pause())) return stop('aborted', 'Aborted.');
    const i3 = await interrupted();
    if (i3) return i3;

    // 4. dialog: final ownership gate
    const dialogReady = () => {
      const dialog = select(t, 'removeDialog', document).find(
        (d) => select(t, 'confirmButton', d).length > 0,
      );
      return dialog ?? null;
    };
    const dialog = await waitFor(ctx, dialogReady, 3000);
    if (!dialog) {
      recordMiss(t, 'removeDialog');
      return stop('menu-not-found', 'The unsend dialog did not appear.');
    }
    const everyone = select(t, 'unsendForEveryone', dialog)[0];
    if (!everyone && !itemSaysUnsend) {
      return stop('not-own', 'Messenger only offers "Remove for you": not your message.');
    }

    if (mode === 'dry') {
      await backOut(ctx, t);
      return finish(t, {
        ok: true,
        data: {
          key: target.key,
          mode,
          result: 'verified',
          before: slot.identical,
          after: slot.identical,
        },
        misses: [],
      });
    }

    // 5. live: choose "for everyone", then confirm
    if (everyone) {
      click(everyone);
      if (!(await ctx.pause())) return stop('aborted', 'Aborted.');
      const i4 = await interrupted();
      if (i4) return i4;
    }
    const confirm = dialogReady();
    const localBeforeClick = groupCountInWindow(readWindow(t), slot.index, target);
    if (!click(confirm ? select(t, 'confirmButton', confirm)[0] : null)) {
      return stop('menu-not-found', 'Confirm button disappeared.');
    }

    // 6. post-action assertion: the slot now holds a placeholder, or one fewer identical message
    const before = slot.identical;
    let after = before;
    const localBefore = localBeforeClick;
    const confirmed = await waitFor(
      ctx,
      () => {
        const w = readWindow(t);
        const local =
          w.length > slot.index ? groupCountInWindow(w, slot.index, target) : localBefore;
        const count = before - (localBefore - local);
        after = Math.min(after, count);
        const now = w[slot.index]?.token;
        const placeholder = Boolean(now && now.kind === 'message' && now.unsent);
        return placeholder || count < before ? true : null;
      },
      1200,
    );
    let ok = Boolean(confirmed);
    if (!ok) {
      // Re-count properly across the group (the window may have shifted).
      if (!(await ctx.pause())) return finish(t, failure('aborted', 'Aborted after confirm.'));
      const again = await locate(ctx, t, target);
      if (again === 'not-found') {
        ok = true; // the message no longer exists at its slot
        after = before - 1;
      } else if (again.token.kind === 'message' && again.token.unsent) {
        ok = true;
        after = again.identical;
      } else {
        after = again.identical;
        ok = after < before;
      }
    }
    if (!ok) {
      return finish(
        t,
        failure('assert-failed', `Still ${after} identical message(s) after unsend.`),
      );
    }
    return finish(t, {
      ok: true,
      data: { key: target.key, mode, result: 'deleted', before, after: Math.max(0, after) },
      misses: [],
    });
  } catch (e) {
    await backOut(ctx, t).catch(() => {});
    return crash(t, e);
  }
}

// ── account ─────────────────────────────────────────────────────────────────────────────

/** The logged-in account's picture (and name, if the page labels it). Fail-soft: nulls. */
export function getAccount(ctx: AdapterContext): AdapterResult<AccountInfo> {
  const t = newTracker('getAccount', ctx.debug);
  try {
    const els = select(t, 'accountAvatar', document);
    if (els.length === 0) recordMiss(t, 'accountAvatar');
    const labelled = els[0]?.closest('[aria-label]');
    const label = labelled?.getAttribute('aria-label')?.trim() ?? '';
    const name = label && !/your profile|settings|account/i.test(label) ? label : null;
    return finish(t, { ok: true, data: { name, avatarUrl: avatarOf(els) }, misses: [] });
  } catch (e) {
    return crash(t, e);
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
