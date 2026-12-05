/* Side-panel steps that talk to the content script. Each is one bounded request (plus the
 * documented fallbacks), and never throws: failures come back as { ok: false, detail }.
 */

import { getActiveTab, navigateTab, sendToTab } from '../extension/shared/extensionApi';
import {
  failure,
  type AdapterResult,
  type ExtractReport,
  type MessageRecord,
} from '../extension/shared/protocol';
import { isMessengerUrl } from '../content/parse';
import type { Message, Person } from '../store/appStore';

export const OPEN_TIMEOUT_MS = 30_000;
export const SCAN_TIMEOUT_MS = 300_000;
/** Older-history loads per scan; each is one paced scroll to the top. */
export const SCAN_MAX_SCROLLS = 60;

export type TabResult = { ok: true; tabId: number } | { ok: false; detail: string };

/** The active tab, if it is a Messenger page. */
export async function messengerTab(): Promise<TabResult> {
  const tab = await getActiveTab();
  if (!tab) return { ok: false, detail: 'No active tab found.' };
  // Host permissions make the URL visible for facebook.com / messenger.com, so no URL means
  // some other site.
  if (!isMessengerUrl(tab.url)) {
    return { ok: false, detail: 'Open facebook.com/messages or messenger.com in this tab.' };
  }
  return { ok: true, tabId: tab.id };
}

/**
 * Make sure `person`'s conversation is open: click it in the chats list, or, if it isn't
 * mounted there, navigate the tab to its URL and try again.
 */
export async function openConversationInTab(
  tabId: number,
  person: Person,
  debug: boolean,
): Promise<AdapterResult<{ threadId: string }>> {
  const req = { type: 'openConversation' as const, debug, threadId: person.id };
  const first = await sendToTab(tabId, req, { timeoutMs: OPEN_TIMEOUT_MS });
  if (first.ok || first.error !== 'target-not-found' || !person.href) return first;
  if (!(await navigateTab(tabId, person.href))) return first;
  return sendToTab(tabId, req, { timeoutMs: OPEN_TIMEOUT_MS });
}

export function toMessage(r: MessageRecord): Message {
  return {
    id: r.key,
    threadId: r.threadId,
    author: r.author,
    text: r.text,
    hasAttachment: r.hasAttachment,
    timestamp: r.timestamp,
    timestampLabel: r.timestampLabel,
    position: r.position,
    unsent: r.unsent,
  };
}

/** Open the conversation and extract every message back to `stopBeforeTs`. */
export async function scanConversation(
  tabId: number,
  person: Person,
  stopBeforeTs: number | null,
  debug: boolean,
  isCancelled: () => boolean = () => false,
): Promise<AdapterResult<ExtractReport>> {
  const opened = await openConversationInTab(tabId, person, debug);
  if (!opened.ok) return opened;
  if (isCancelled()) return failure('aborted', 'Stopped.');
  return sendToTab(
    tabId,
    {
      type: 'getMessages',
      debug,
      threadId: person.id,
      stopBeforeTs,
      maxScrolls: SCAN_MAX_SCROLLS,
    },
    { timeoutMs: SCAN_TIMEOUT_MS },
  );
}
