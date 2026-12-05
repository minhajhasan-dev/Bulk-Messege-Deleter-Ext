import { create } from 'zustand';
import { storageSet } from '../extension/shared/extensionApi';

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

export type Message = {
  id: string;
  author: 'me' | 'them' | string;
  text?: string;
  hasAttachment?: boolean;
  timestamp: number; // ms epoch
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
  searchQuery: string;
  selectedPerson: Person | null;
  filters: Filters;
  matchedMessages: Message[];
  previewStats: PreviewStats | null;
  runState: RunState;
  progress: { processed: number; deleted: number; total: number };
  logs: LogEntry[];

  setPeople: (p: Person[]) => void;
  setLoadingPeople: (b: boolean) => void;
  setPeopleError: (e: string | null) => void;
  setDebug: (b: boolean) => void;
  setSearchQuery: (q: string) => void;
  setSelectedPerson: (p: Person | null) => void;
  setFilters: (f: Filters) => void;
  setMatchedMessages: (m: Message[]) => void;
  setPreviewStats: (s: PreviewStats | null) => void;
  setRunState: (s: RunState) => void;
  setProgress: (p: { processed: number; deleted: number; total: number }) => void;
  addLog: (l: LogEntry) => void;
  resetRun: () => void;
};

export const useAppStore = create<AppState>((set) => ({
  people: [],
  loadingPeople: false,
  peopleError: null,
  debug: false,
  searchQuery: '',
  selectedPerson: null,
  filters: { type: 'includeAttachments', timeWindow: null },
  matchedMessages: [],
  previewStats: null,
  runState: 'idle',
  progress: { processed: 0, deleted: 0, total: 0 },
  logs: [],

  setPeople: (p) => set({ people: p }),
  setLoadingPeople: (b) => set({ loadingPeople: b }),
  setPeopleError: (e) => set({ peopleError: e }),
  setDebug: (b) => {
    set({ debug: b });
    storageSet(DEBUG_STORAGE_KEY, b);
  },
  setSearchQuery: (q) => set({ searchQuery: q }),
  setSelectedPerson: (p) => set({ selectedPerson: p }),
  setFilters: (f) => set({ filters: f }),
  setMatchedMessages: (m) => set({ matchedMessages: m }),
  setPreviewStats: (s) => set({ previewStats: s }),
  setRunState: (s) => set({ runState: s }),
  setProgress: (p) => set({ progress: p }),
  addLog: (l) => set((st) => ({ logs: [...st.logs.slice(-200), l] })),
  resetRun: () =>
    set({
      runState: 'idle',
      progress: { processed: 0, deleted: 0, total: 0 },
      matchedMessages: [],
      previewStats: null,
    }),
}));
