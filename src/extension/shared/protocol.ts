/* Typed messages between the side panel and the content script.
 * The side panel sends a ContentRequest to the tab with sendToTab(); the content script answers
 * with an AdapterResult. Data shapes here are shared by both bundles (type-only for the panel).
 */

export type SelectorMiss = { key: string; scope: string };

export type StepError =
  // reported by the adapter
  | 'not-messenger'
  | 'not-logged-in'
  | 'pane-not-found'
  | 'target-not-found'
  | 'not-own'
  | 'menu-not-found'
  | 'assert-failed'
  | 'blocked'
  | 'aborted'
  | 'unexpected'
  // reported by the transport (sendToTab)
  | 'no-tab'
  | 'unreachable'
  | 'timeout';

export type AdapterResult<T> =
  | { ok: true; data: T; misses: SelectorMiss[] }
  | { ok: false; error: StepError; detail: string; misses: SelectorMiss[] };

export type ConversationRecord = {
  /** Stable id for the thread: the URL id, prefixed `e2ee:` for end-to-end encrypted threads. */
  threadId: string;
  href: string;
  name: string;
  lastActivityTs: number | null;
  lastActivityLabel: string;
  hasAttachment: boolean;
  unread: boolean;
};

export type ProbeReport = {
  url: string;
  isMessenger: boolean;
  /** Match count per SELECTORS key against the whole document. */
  hits: Record<string, number>;
};

export type ProbeRequest = { type: 'probe'; debug: boolean };
export type GetPeopleRequest = {
  type: 'getPeople';
  debug: boolean;
  maxConversations: number;
  maxScrolls: number;
};
export type AbortRequest = { type: 'abort' };

export type ContentRequest = ProbeRequest | GetPeopleRequest | AbortRequest;

type ResponseData = {
  probe: ProbeReport;
  getPeople: ConversationRecord[];
  abort: { aborted: true };
};

export type ResponseFor<R extends ContentRequest> = AdapterResult<ResponseData[R['type']]>;

const REQUEST_TYPES: ReadonlySet<string> = new Set<ContentRequest['type']>([
  'probe',
  'getPeople',
  'abort',
]);

export function isContentRequest(x: unknown): x is ContentRequest {
  if (typeof x !== 'object' || x === null) return false;
  const { type } = x as { type?: unknown };
  return typeof type === 'string' && REQUEST_TYPES.has(type);
}

export function isAdapterResult(x: unknown): x is AdapterResult<unknown> {
  if (typeof x !== 'object' || x === null) return false;
  const r = x as { ok?: unknown; misses?: unknown };
  return typeof r.ok === 'boolean' && Array.isArray(r.misses);
}

export function failure(error: StepError, detail: string, misses: SelectorMiss[] = []) {
  return { ok: false as const, error, detail, misses };
}
