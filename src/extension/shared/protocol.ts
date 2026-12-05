import type { Authorship } from '../../logic/authorship';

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
  | 'tab-hidden'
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
  /** Profile picture URL (Facebook CDN only), or null to show initials. */
  avatarUrl: string | null;
};

/** The logged-in account as shown in Messenger's top bar. */
export type AccountInfo = { name: string | null; avatarUrl: string | null };

export type MessageRecord = {
  /** Stable id: see messageKey() in content/parse.ts. */
  key: string;
  threadId: string;
  author: Authorship;
  text: string;
  hasAttachment: boolean;
  /** A "You unsent a message" placeholder. Never a deletion target. */
  unsent: boolean;
  /** Timestamp of the message's group (nearest separator above), or null if unknown. */
  timestamp: number | null;
  timestampLabel: string;
  /** Index of this message among the message rows of its group, from 0. */
  position: number;
};

export type ExtractReport = {
  threadId: string;
  messages: MessageRecord[];
  /** True when history was loaded back to `stopBeforeTs` or to the start of the conversation. */
  complete: boolean;
  /** Oldest group timestamp that was loaded, if any. */
  oldestTs: number | null;
};

/** What the deletion step needs to find one message again in the live DOM. */
export type DeleteTarget = {
  threadId: string;
  key: string;
  timestamp: number;
  position: number;
  text: string;
  hasAttachment: boolean;
};

export type DeleteOutcome = {
  key: string;
  mode: 'dry' | 'live';
  /**
   * deleted: unsent and confirmed by the post-action assertion.
   * verified: dry run reached the final confirm button and backed out.
   * gone: the message's slot already holds an unsent placeholder (deleted earlier).
   */
  result: 'deleted' | 'verified' | 'gone';
  /** Identical own messages in the target's group before/after the action (assertion evidence). */
  before: number;
  after: number;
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
export type OpenConversationRequest = {
  type: 'openConversation';
  debug: boolean;
  threadId: string;
};
export type GetMessagesRequest = {
  type: 'getMessages';
  debug: boolean;
  threadId: string;
  /** Stop loading older history once a group older than this is loaded (null: load all). */
  stopBeforeTs: number | null;
  maxScrolls: number;
};
export type DeleteMessageRequest = {
  type: 'deleteMessage';
  debug: boolean;
  mode: 'dry' | 'live';
  target: DeleteTarget;
};
export type GetAccountRequest = { type: 'getAccount'; debug: boolean };
export type AbortRequest = { type: 'abort' };

export type ContentRequest =
  | ProbeRequest
  | GetPeopleRequest
  | OpenConversationRequest
  | GetMessagesRequest
  | DeleteMessageRequest
  | GetAccountRequest
  | AbortRequest;

type ResponseData = {
  probe: ProbeReport;
  getPeople: ConversationRecord[];
  openConversation: { threadId: string };
  getMessages: ExtractReport;
  deleteMessage: DeleteOutcome;
  getAccount: AccountInfo;
  abort: { aborted: true };
};

export type ResponseFor<R extends ContentRequest> = AdapterResult<ResponseData[R['type']]>;

const REQUEST_TYPES: ReadonlySet<string> = new Set<ContentRequest['type']>([
  'probe',
  'getPeople',
  'openConversation',
  'getMessages',
  'deleteMessage',
  'getAccount',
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
