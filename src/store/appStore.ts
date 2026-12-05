import { create } from 'zustand';
import { storageSet } from '../extension/shared/extensionApi';
import { DEFAULT_BATCH_CAP, clampBatchCap, type RunRecord } from '../logic/runMachine';

export const DEBUG_STORAGE_KEY = 'bmd.debug';

export type Person = {
  id: string;
  name: string;
  avatarUrl?: string;
  threadId?: string;
  lastActivityTs?: number | null;
  unread?: boolean;
  /** Last message in the thread was an attachment (from the chats-list preview). */
  hasAttachment?: boolean;
  /** Absolute thread URL, used to open the conversation. */
  href?: string;
};

/** The logged-in Messenger account, so you can see whose messages will be affected. */
export type Account = { name: string | null; avatarUrl: string | null };

export type Message = {
  /** Stable message key (see messageKey in content/parse.ts). */
  id: string;
  author: 'me' | 'them' | 'unknown' | string;
  text?: string;
  hasAttachment?: boolean;
  /** ms epoch of the message's timestamp group; null when unknown (then it never matches). */
  timestamp: number | null;
  timestampLabel?: string;
  /** Position within its timestamp group (needed to find it again for deletion). */
  position?: number;
  /** "You unsent a message" placeholder: never matches. */
  unsent?: boolean;
  threadId?: string;
};

/** What the last preview scanned in the open conversation. */
export type ScanInfo = {
  threadId: string;
  scanned: number;
  mine: number;
  unknown: number;
  /** History was loaded back to the From date (or the start of the conversation). */
  complete: boolean;
  oldestTs: number | null;
  /** Matches left out because an earlier run already deleted them. */
  alreadyDeleted: number;
};

export type MessageType = 'textOnly' | 'includeAttachments';

export type Filters = {
  fromDate?: string; // yyyy-mm-dd
  toDate?: string; // yyyy-mm-dd
  timeWindow?: { startMinutes: number; endMinutes: number } | null; // minutes since midnight
  keyword?: string; // case-insensitive contains
  type?: MessageType;
};

export type PreviewStats = {
  count: number;
  histogram: { date: string; count: number }[];
  samples: Message[];
};

export type RunState = 'idle' | 'previewing' | 'running' | 'paused' | 'error' | 'done';

export type LogEntry = { ts: number; level: 'info' | 'warn' | 'error'; message: string };

export type AppState = {
  people: Person[];
  loadingPeople: boolean;
  /** Why the people list could not load (wrong page, logged out, unreachable…), or null. */
  peopleError: string | null;
  /** Debug mode: the adapter dumps what it resolved to the page console. Persisted. */
  debug: boolean;
  account: Account | null;
  searchQuery: string;
  selectedPerson: Person | null;
  filters: Filters;
  matchedMessages: Message[];
  previewStats: PreviewStats | null;
  scan: ScanInfo | null;
  /** Which chat the current search results belong to. Results are never used for another one. */
  previewThreadId: string | null;
  previewError: string | null;
  runState: RunState;
  progress: { processed: number; deleted: number; total: number };
  /** The current / last run. Lives here (and in storage), never in the service worker. */
  run: RunRecord | null;
  /** Max deletions (or dry verifications) before the run pauses for you to continue. */
  batchCap: number;
  /** Set when a dry run finished: which match set it verified, and which keys passed. */
  dryVerified: { matchHash: string; keys: string[] } | null;
  /** Rows in the persisted deletion log (CSV). */
  logCount: number;
  logs: LogEntry[];

  setPeople: (p: Person[]) => void;
  setLoadingPeople: (b: boolean) => void;
  setPeopleError: (e: string | null) => void;
  setDebug: (b: boolean) => void;
  setAccount: (a: Account | null) => void;
  setSearchQuery: (q: string) => void;
  setSelectedPerson: (p: Person | null) => void;
  setFilters: (f: Filters) => void;
  setMatchedMessages: (m: Message[]) => void;
  setPreviewStats: (s: PreviewStats | null) => void;
  setScan: (s: ScanInfo | null) => void;
  setPreviewError: (e: string | null) => void;
  setRunState: (s: RunState) => void;
  setProgress: (p: { processed: number; deleted: number; total: number }) => void;
  setRun: (r: RunRecord | null) => void;
  setBatchCap: (n: number) => void;
  setDryVerified: (v: { matchHash: string; keys: string[] } | null) => void;
  addLog: (l: LogEntry) => void;
  resetRun: () => void;
};

export const useAppStore = create<AppState>((set) => ({
  people: [],
  loadingPeople: false,
  peopleError: null,
  debug: false,
  account: null,
  searchQuery: '',
  selectedPerson: null,
  filters: { type: 'includeAttachments', timeWindow: null },
  matchedMessages: [],
  previewStats: null,
  scan: null,
  previewThreadId: null,
  previewError: null,
  runState: 'idle',
  progress: { processed: 0, deleted: 0, total: 0 },
  run: null,
  batchCap: DEFAULT_BATCH_CAP,
  dryVerified: null,
  logCount: 0,
  logs: [],

  setPeople: (p) => set({ people: p }),
  setLoadingPeople: (b) => set({ loadingPeople: b }),
  setPeopleError: (e) => set({ peopleError: e }),
  setAccount: (a) => set({ account: a }),
  setDebug: (b) => {
    set({ debug: b });
    storageSet(DEBUG_STORAGE_KEY, b);
  },
  setSearchQuery: (q) => set({ searchQuery: q }),
  setSelectedPerson: (p) => set({ selectedPerson: p }),
  setFilters: (f) => set({ filters: f }),
  setMatchedMessages: (m) => set({ matchedMessages: m }),
  setPreviewStats: (s) => set({ previewStats: s }),
  setScan: (s) => set({ scan: s }),
  setPreviewError: (e) => set({ previewError: e }),
  setRunState: (s) => set({ runState: s }),
  setProgress: (p) => set({ progress: p }),
  setRun: (r) => set({ run: r }),
  setBatchCap: (n) => set({ batchCap: clampBatchCap(n) }),
  setDryVerified: (v) => set({ dryVerified: v }),
  addLog: (l) => set((st) => ({ logs: [...st.logs.slice(-200), l] })),
  resetRun: () =>
    set({
      runState: 'idle',
      progress: { processed: 0, deleted: 0, total: 0 },
      matchedMessages: [],
      previewStats: null,
    }),
}));
