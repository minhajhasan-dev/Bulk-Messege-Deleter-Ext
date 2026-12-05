/* Debug output for the adapter. Nothing here knows about Messenger: it prints whatever the adapter
 * resolved so selectors can be corrected by hand. Open the page's DevTools console to read it.
 */

import type { SelectorMiss } from '../extension/shared/protocol';

const OUTLINE = '2px solid #e0f';
const OUTLINE_MS = 2000;

/** Collects what one adapter call resolved: hit counts per selector, misses, matched elements. */
export type Tracker = {
  scope: string;
  debug: boolean;
  hits: Map<string, number>;
  misses: SelectorMiss[];
  /** Only filled in debug mode, and only used for a short visual outline. */
  matched: Element[];
};

export function newTracker(scope: string, debug: boolean): Tracker {
  return { scope, debug, hits: new Map(), misses: [], matched: [] };
}

/** Record a miss once per selector key per call, and always warn (debug or not). */
export function recordMiss(t: Tracker, key: string): void {
  if (t.misses.some((m) => m.key === key)) return;
  t.misses.push({ key, scope: t.scope });
  // eslint-disable-next-line no-console
  console.warn(`[BMD] selector miss: ${key} (in ${t.scope}) — check SELECTORS.${key}`);
}

/** Briefly outline matched elements so you can see what each selector hit. Cosmetic only. */
function outline(elements: Element[]): void {
  elements.slice(0, 60).forEach((el) => {
    if (!(el instanceof HTMLElement)) return;
    const { style } = el;
    const prev = style.getPropertyValue('outline');
    style.setProperty('outline', OUTLINE);
    setTimeout(() => {
      if (prev) style.setProperty('outline', prev);
      else style.removeProperty('outline');
    }, OUTLINE_MS);
  });
}

/** In debug mode, dump the tracker and the result to the console. */
export function dump(t: Tracker, result: unknown): void {
  if (!t.debug) return;
  /* eslint-disable no-console */
  console.groupCollapsed(`[BMD] ${t.scope}`);
  console.log('selector hits');
  console.table(Object.fromEntries(t.hits));
  if (t.misses.length) console.warn('misses', t.misses);
  console.log('result', result);
  console.groupEnd();
  /* eslint-enable no-console */
  outline(t.matched);
}
