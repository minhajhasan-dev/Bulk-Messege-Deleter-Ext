/* Safe wrapper around chrome.runtime APIs with optional dev shim for localhost.
 * - isExtensionEnv: detect if running inside a Chrome extension
 * - onMessageAdd / onMessageRemove: safe listener registration
 * - sendMessage: safe messaging (no-op outside extension unless dev shim enabled)
 * - connect: safe runtime.connect
 * - getActiveTab / sendToTab / ensureContentScript: side panel → content script messaging
 * - storageGet / storageSet: chrome.storage.local (localStorage in dev)
 */

import { failure, isAdapterResult, type ContentRequest, type ResponseFor } from './protocol';

// Lightweight internal event emitter for the dev shim
// Return true to keep the channel open for an async sendResponse (chrome.runtime semantics).
type Listener = (
  message: unknown,
  sender?: unknown,
  sendResponse?: (response?: unknown) => void,
) => void | boolean;

const listeners = new Set<Listener>();
let devShimBootstrapped = false;

function getImportMetaEnv(): Record<string, unknown> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return ((import.meta as any) && (import.meta as any).env) || {};
  } catch {
    return {};
  }
}

function isLocalhost(): boolean {
  if (typeof window === 'undefined') return false;
  const { hostname, protocol } = window.location;
  return (
    (protocol === 'http:' || protocol === 'https:') &&
    (/^(localhost|127\.0\.0\.1)$/i.test(hostname) || hostname.endsWith('.localhost'))
  );
}

export function isExtensionEnv(): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c = (globalThis as any).chrome;
    return !!(c && c.runtime && (c.runtime.id || typeof c.runtime.sendMessage === 'function'));
  } catch {
    return false;
  }
}

function isDevShimEnabled(): boolean {
  const env = getImportMetaEnv();
  const flag = String(env.VITE_DEV_SHIM || '').toLowerCase();
  return !isExtensionEnv() && isLocalhost() && (flag === 'true' || flag === '1' || flag === 'yes');
}

export const devShimActive = isDevShimEnabled();

function dispatchShimMessage(message: unknown) {
  listeners.forEach((l) => {
    try {
      l(message);
    } catch {
      // ignore listener errors in shim
    }
  });
}

function bootstrapDevShimIfNeeded() {
  if (!devShimActive || devShimBootstrapped) return;
  devShimBootstrapped = true;

  // Send a small initial state message so the UI can render meaningful information in dev
  // after someone attaches a listener.
  setTimeout(() => {
    const payload = {
      site: 'localhost',
      status: 'idle',
      selectedIds: [],
      progress: { scanned: 0, deleted: 0, totalToDelete: 0 },
      threads: [],
      errors: [],
    };
    dispatchShimMessage({ type: 'state', payload });
  }, 50);
}

export function onMessageAdd(cb: Listener): void {
  if (isExtensionEnv()) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (globalThis as any).chrome.runtime.onMessage.addListener(cb);
    return;
  }
  if (devShimActive) {
    bootstrapDevShimIfNeeded();
    listeners.add(cb);
  }
}

export function onMessageRemove(cb: Listener): void {
  if (isExtensionEnv()) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (globalThis as any).chrome.runtime.onMessage.removeListener(cb);
    return;
  }
  if (devShimActive) listeners.delete(cb);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function sendMessage(message: any): Promise<unknown> {
  if (isExtensionEnv()) {
    return new Promise((resolve) => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (globalThis as any).chrome.runtime.sendMessage(message, (resp: any) => {
          resolve(resp);
        });
      } catch (e) {
        resolve({ ok: false, error: String((e as Error).message || e) });
      }
    });
  }
  if (devShimActive) {
    // In the dev shim, just loop messages back to listeners and return a canned response for known types
    setTimeout(() => dispatchShimMessage(message), 0);
    if (message?.type === 'getState') {
      return {
        ok: true,
        state: {
          site: 'localhost',
          progress: {},
          status: 'idle',
          threads: [],
          selectedIds: [],
          errors: [],
        },
      };
    }
    return { ok: true, echo: message };
  }
  return { ok: false, error: 'Not in extension environment' };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function connect(name?: string): unknown {
  if (isExtensionEnv()) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (globalThis as any).chrome.runtime.connect(name ? { name } : undefined);
  }
  if (!devShimActive) return null;

  // Minimal Port-like shim
  const portListeners = new Set<(msg: unknown) => void>();
  const disconnectListeners = new Set<() => void>();

  const port = {
    name: name || 'dev-shim',
    onMessage: {
      addListener(fn: (msg: unknown) => void) {
        portListeners.add(fn);
      },
      removeListener(fn: (msg: unknown) => void) {
        portListeners.delete(fn);
      },
    },
    onDisconnect: {
      addListener(fn: () => void) {
        disconnectListeners.add(fn);
      },
      removeListener(fn: () => void) {
        disconnectListeners.delete(fn);
      },
    },
    postMessage(msg: unknown) {
      setTimeout(() => {
        portListeners.forEach((l) => l({ echo: msg }));
      }, 0);
    },
    disconnect() {
      disconnectListeners.forEach((l) => l());
      portListeners.clear();
      disconnectListeners.clear();
    },
  } as const;

  return port;
}

// ── Side panel → content script ────────────────────────────────────────────────────────────

type ChromeApi = typeof chrome;

function getChrome(): ChromeApi | null {
  try {
    return typeof chrome !== 'undefined' && chrome.runtime ? chrome : null;
  } catch {
    return null;
  }
}

export type ActiveTab = { id: number; url: string | null };

/** The active tab of the side panel's window, or null outside the extension. */
export async function getActiveTab(): Promise<ActiveTab | null> {
  const c = getChrome();
  if (!c?.tabs) return null;
  try {
    const [tab] = await c.tabs.query({ active: true, currentWindow: true });
    if (!tab || tab.id === undefined) return null;
    return { id: tab.id, url: tab.url ?? null };
  } catch {
    return null;
  }
}

/** Inject the content script into a tab that doesn't have it (e.g. open before install/reload). */
export async function ensureContentScript(tabId: number): Promise<boolean> {
  const c = getChrome();
  if (!c?.scripting) return false;
  try {
    await c.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    return true;
  } catch {
    return false;
  }
}

function rawSendToTab(
  c: ChromeApi,
  tabId: number,
  message: ContentRequest,
): Promise<{ resp: unknown } | { lastError: string }> {
  return new Promise((resolve) => {
    try {
      c.tabs.sendMessage(tabId, message, (resp: unknown) => {
        const err = c.runtime.lastError;
        resolve(err ? { lastError: err.message ?? 'unknown error' } : { resp });
      });
    } catch (e) {
      resolve({ lastError: String((e as Error)?.message ?? e) });
    }
  });
}

const UNREACHABLE = /receiving end does not exist|could not establish connection/i;

/**
 * Send one request to the content script in `tabId` and wait for its AdapterResult.
 * Never rejects. If no content script answers, injects it once and retries. On timeout,
 * sends `abort` so the step stops at its next action.
 */
export async function sendToTab<R extends ContentRequest>(
  tabId: number,
  message: R,
  opts: { timeoutMs: number },
): Promise<ResponseFor<R>> {
  const c = getChrome();
  if (!c?.tabs) {
    return failure('no-tab', 'Not running as an extension.') as ResponseFor<R>;
  }

  const attempt = async (): Promise<ResponseFor<R> | 'unreachable'> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), opts.timeoutMs);
    });
    const out = await Promise.race([rawSendToTab(c, tabId, message), timeout]);
    clearTimeout(timer);
    if (out === 'timeout') {
      if (message.type !== 'abort') rawSendToTab(c, tabId, { type: 'abort' });
      return failure('timeout', `No answer within ${opts.timeoutMs} ms.`) as ResponseFor<R>;
    }
    if ('lastError' in out) {
      if (UNREACHABLE.test(out.lastError)) return 'unreachable';
      return failure('unreachable', out.lastError) as ResponseFor<R>;
    }
    if (!isAdapterResult(out.resp)) {
      return failure('unexpected', 'Malformed answer from the content script.') as ResponseFor<R>;
    }
    return out.resp as ResponseFor<R>;
  };

  const first = await attempt();
  if (first !== 'unreachable') return first;
  if (!(await ensureContentScript(tabId))) {
    return failure(
      'unreachable',
      'Could not reach the page. Reload the Messenger tab and try again.',
    ) as ResponseFor<R>;
  }
  const second = await attempt();
  return second === 'unreachable'
    ? (failure('unreachable', 'The page did not answer after re-injection.') as ResponseFor<R>)
    : second;
}

// ── Storage ────────────────────────────────────────────────────────────────────────────────

/** Read a value from chrome.storage.local (localStorage outside the extension). */
export async function storageGet(key: string): Promise<unknown> {
  const c = getChrome();
  try {
    if (c?.storage?.local) {
      const got = await c.storage.local.get(key);
      return got[key];
    }
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** Write a value to chrome.storage.local (localStorage outside the extension). */
export async function storageSet(key: string, value: unknown): Promise<void> {
  const c = getChrome();
  try {
    if (c?.storage?.local) {
      await c.storage.local.set({ [key]: value });
      return;
    }
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage is best-effort; callers keep working with in-memory state
  }
}

/**
 * Point `tabId` at `url` and wait until it has finished loading (or `timeoutMs` passes).
 * Used to open a conversation that isn't mounted in the chats list.
 */
export async function navigateTab(
  tabId: number,
  url: string,
  timeoutMs = 20_000,
): Promise<boolean> {
  const c = getChrome();
  if (!c?.tabs) return false;
  return new Promise((resolve) => {
    const state: {
      settled: boolean;
      timer?: ReturnType<typeof setTimeout>;
      listener?: (id: number, info: { status?: string }) => void;
    } = { settled: false };
    const done = (ok: boolean) => {
      if (state.settled) return;
      state.settled = true;
      if (state.listener) c.tabs.onUpdated.removeListener(state.listener);
      clearTimeout(state.timer);
      resolve(ok);
    };
    state.listener = (id, info) => {
      if (id === tabId && info.status === 'complete') done(true);
    };
    state.timer = setTimeout(() => done(false), timeoutMs);
    c.tabs.onUpdated.addListener(state.listener);
    c.tabs.update(tabId, { url }).catch(() => done(false));
  });
}
