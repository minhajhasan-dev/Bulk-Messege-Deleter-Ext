/* Authorship: who wrote a message row.
 *
 * Deletion decisions go through classifyAuthorship() ONLY. It works on plain signals the
 * Messenger adapter extracts (so no Messenger selectors live here) and answers 'unknown'
 * whenever the evidence is thin or contradictory. Unknown is never deleted.
 */

export type Authorship = 'me' | 'them' | 'unknown';

/** Evidence about one message row, extracted by the adapter. */
export type AuthorshipSignals = {
  /** A marker Messenger only puts on your own messages was found on the row. */
  outgoingMarker: boolean;
  /** The row is explicitly attributed to "You" (e.g. a screen-reader "You sent" heading). */
  youLabel: boolean;
  /** Bubble sits right of the pane centre (true), left (false), or unmeasurable (null). */
  alignedEnd: boolean | null;
  /** The row names another sender ("Alex sent", sender avatar/name). */
  incomingSender: boolean;
  /** The row is a "You unsent a message" placeholder. Never actionable. */
  unsent: boolean;
};

/**
 * 'me' needs at least two independent positive signals and no negative one.
 * 'them' needs negative evidence and no positive one. Anything else is 'unknown'.
 */
export function classifyAuthorship(s: AuthorshipSignals): Authorship {
  if (s.unsent) return 'unknown';
  const positives = [s.outgoingMarker, s.youLabel, s.alignedEnd === true].filter(Boolean).length;
  const negatives = [s.incomingSender, s.alignedEnd === false].filter(Boolean).length;
  if (positives > 0 && negatives > 0) return 'unknown';
  if (positives >= 2) return 'me';
  if (negatives > 0) return 'them';
  return 'unknown';
}

/**
 * Loose "probably mine" hint over generic attributes. It is a HINT for display only and is
 * never used to decide what gets deleted: use classifyAuthorship() for that.
 * Class names are matched as whole tokens, so "message" no longer counts as "me", and message
 * text is ignored entirely (anyone can type "You: …").
 */
export function isLikelyMyMessage(el: Element): boolean {
  const ariaLabel = el.getAttribute('aria-label') || '';
  const dataTestid = el.getAttribute('data-testid') || '';
  const classTokens = (typeof el.className === 'string' ? el.className : '')
    .toLowerCase()
    .split(/\s+/);

  if (/^you[:-]/i.test(ariaLabel.trim())) return true;
  if (classTokens.some((c) => /^(outgoing|own|self|me|mine|yours)$/.test(c))) return true;
  if (/\b(outgoing|own_message|self_message)\b/i.test(dataTestid)) return true;

  const style = (el as HTMLElement).style || ({} as CSSStyleDeclaration);
  if (style.alignSelf && /^(flex-end|end)$/.test(style.alignSelf)) return true;

  let node: Element | null = el;
  let depth = 0;
  while (node && depth < 3) {
    const dataAuthor = (node.getAttribute('data-author') || '').toLowerCase();
    if (/^(me|self|you)$/.test(dataAuthor)) return true;
    node = node.parentElement;
    depth += 1;
  }

  return false;
}
