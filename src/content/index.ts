/* Content script entry: routes side-panel requests to the Messenger adapter.
 * Stateless between steps except for the abort token. Nothing thrown here reaches the UI:
 * every handler is wrapped and answers with an AdapterResult.
 */

import { onMessageAdd } from '../extension/shared/extensionApi';
import {
  failure,
  isContentRequest,
  type AdapterResult,
  type ContentRequest,
} from '../extension/shared/protocol';
import { pace } from '../logic/pacing';
import {
  deleteMessage,
  extractMessages,
  getAccount,
  listConversations,
  openConversation,
  probe,
  type AdapterContext,
} from './adapters/messenger';

/** Incremented by `abort`; a step is aborted once the token moves past the one it started with. */
let abortToken = 0;

/**
 * Re-injection (after an extension reload) can leave an older copy of this script listening.
 * Only the newest copy answers.
 */
const INSTANCE_KEY = '__bulkMessageDeleterInstance';
const instance = Math.random().toString(36).slice(2);
(globalThis as Record<string, unknown>)[INSTANCE_KEY] = instance;
const isCurrentInstance = () => (globalThis as Record<string, unknown>)[INSTANCE_KEY] === instance;

function contextFor(debug: boolean): AdapterContext {
  const startedAt = abortToken;
  const isAborted = () => abortToken !== startedAt;
  return { debug, isAborted, pause: () => pace(isAborted) };
}

async function handle(req: ContentRequest): Promise<AdapterResult<unknown>> {
  switch (req.type) {
    case 'abort':
      abortToken += 1;
      return { ok: true, data: { aborted: true }, misses: [] };
    case 'probe':
      return probe(contextFor(req.debug));
    case 'getPeople':
      return listConversations(contextFor(req.debug), {
        maxConversations: req.maxConversations,
        maxScrolls: req.maxScrolls,
      });
    case 'openConversation':
      return openConversation(contextFor(req.debug), req.threadId);
    case 'getMessages':
      return extractMessages(contextFor(req.debug), req.threadId, {
        stopBeforeTs: req.stopBeforeTs,
        maxScrolls: req.maxScrolls,
      });
    case 'getAccount':
      return getAccount(contextFor(req.debug));
    case 'deleteMessage':
      return deleteMessage(contextFor(req.debug), req.mode, req.target);
    default:
      return failure('unexpected', 'Unknown request');
  }
}

onMessageAdd((message, _sender, sendResponse) => {
  if (!isCurrentInstance() || !isContentRequest(message) || !sendResponse) return false;
  handle(message)
    .then(sendResponse)
    .catch((e: unknown) => sendResponse(failure('unexpected', String(e))));
  return true; // keep the channel open for the async answer
});
