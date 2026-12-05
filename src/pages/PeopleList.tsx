import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Fuse from 'fuse.js';
import { useVirtualizer } from '@tanstack/react-virtual';
import { sendToTab } from '../extension/shared/extensionApi';
import type { ConversationRecord } from '../extension/shared/protocol';
import { Person, useAppStore } from '../store/appStore';
import { formatRelative } from '../logic/format';
import { messengerTab } from '../run/steps';
import { friendlyError } from '../run/preview';
import Avatar from '../components/Avatar';
import Troubleshoot from '../components/Troubleshoot';
import { PaperclipIcon, RefreshIcon, SearchIcon, XIcon } from '../components/icons';

const VIRTUALIZE_AFTER = 50;
const ROW_HEIGHT = 56;
/** Chats loaded at first (quick), and added per "Load more". */
const FIRST_PAGE = 30;
const PAGE_STEP = 50;
/** Listing scrolls the chat list with paced pauses, so it gets far longer than one action. */
const LIST_TIMEOUT_MS = 120_000;

export function toPerson(r: ConversationRecord): Person {
  return {
    id: r.threadId,
    threadId: r.threadId,
    name: r.name,
    href: r.href,
    avatarUrl: r.avatarUrl ?? undefined,
    lastActivityTs: r.lastActivityTs,
    unread: r.unread,
    hasAttachment: r.hasAttachment,
  };
}

function PersonRow({ p, onClick }: { p: Person; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex h-14 w-full items-center gap-3 rounded-lg px-2 text-left transition-colors hover:bg-white focus-visible:bg-white"
    >
      <Avatar name={p.name} url={p.avatarUrl} />
      <span className="min-w-0 flex-1">
        <span className={`block truncate ${p.unread ? 'font-semibold' : 'font-medium'}`}>
          {p.name}
        </span>
        <span className="flex items-center gap-1 text-xs text-muted">
          {p.lastActivityTs ? formatRelative(p.lastActivityTs) : null}
          {p.hasAttachment ? (
            <>
              <PaperclipIcon className="h-3 w-3" />
              <span className="sr-only">Last message had an attachment</span>
            </>
          ) : null}
        </span>
      </span>
      {p.unread ? (
        <span className="flex items-center">
          <span className="h-2 w-2 rounded-full bg-pine" aria-hidden="true" />
          <span className="sr-only">Unread</span>
        </span>
      ) : null}
    </button>
  );
}

function SkeletonRows() {
  return (
    <div className="space-y-1 px-2" aria-hidden="true">
      {[0, 1, 2, 3, 4].map((i) => (
        <div key={i} className="flex h-14 items-center gap-3 px-2">
          <span className="h-9 w-9 animate-pulse rounded-full bg-line" />
          <span className="flex-1 space-y-2">
            <span className="block h-3 w-2/5 animate-pulse rounded bg-line" />
            <span className="block h-2.5 w-1/5 animate-pulse rounded bg-line" />
          </span>
        </div>
      ))}
    </div>
  );
}

export default function PeopleList({ onSelect }: { onSelect: (p: Person) => void }) {
  const { people, setPeople, loadingPeople, setLoadingPeople, peopleError, setPeopleError } =
    useAppStore();
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(FIRST_PAGE);
  const [showHelp, setShowHelp] = useState(false);
  const parentRef = useRef<HTMLDivElement | null>(null);
  const busy = useRef(false);

  const load = useCallback(
    async (maxConversations: number) => {
      // One listing at a time: two would fight over the page's scroll position.
      if (busy.current) return;
      busy.current = true;
      setLoadingPeople(true);
      setPeopleError(null);
      try {
        const tab = await messengerTab();
        if (!tab.ok) {
          setPeopleError(tab.detail);
          return;
        }
        const { debug } = useAppStore.getState();
        const res = await sendToTab(
          tab.tabId,
          {
            type: 'getPeople',
            debug,
            maxConversations,
            maxScrolls: Math.ceil(maxConversations / 5),
          },
          { timeoutMs: LIST_TIMEOUT_MS },
        );
        if (!res.ok) {
          setPeopleError(friendlyError(res.error, res.detail));
          return;
        }
        setPeople(res.data.map(toPerson));
        if (res.data.length === 0) {
          setPeopleError(
            'No chats found on this page. Wait for Messenger to finish loading, then reload. If it still says this, open “Having trouble?” below.',
          );
        }
        // Your own picture, so you can see which account will be affected.
        const acct = await sendToTab(tab.tabId, { type: 'getAccount', debug }, { timeoutMs: 5000 });
        if (acct.ok) useAppStore.getState().setAccount(acct.data);
      } finally {
        busy.current = false;
        setLoadingPeople(false);
      }
    },
    [setLoadingPeople, setPeople, setPeopleError],
  );

  // Load once; coming back from a chat keeps the list instead of re-scrolling the page.
  useEffect(() => {
    if (useAppStore.getState().people.length === 0) load(FIRST_PAGE);
  }, [load]);

  const fuse = useMemo(() => new Fuse(people, { keys: ['name'], threshold: 0.3 }), [people]);
  const items = useMemo(
    () => (query.trim() ? fuse.search(query.trim()).map((r) => r.item) : people),
    [people, fuse, query],
  );

  // Always call the hook (rules of hooks); it only does work for long lists.
  const virtualize = items.length > VIRTUALIZE_AFTER;
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
    enabled: virtualize,
  });

  const canLoadMore = !query && people.length >= limit && !peopleError;
  const loadMore = () => {
    const next = limit + PAGE_STEP;
    setLimit(next);
    load(next);
  };

  let body: React.ReactNode;
  if (loadingPeople && people.length === 0) {
    body = <SkeletonRows />;
  } else if (peopleError && people.length === 0) {
    body = (
      <div className="px-4 py-8">
        <p className="font-medium">Can’t load your chats</p>
        <p className="mt-1 text-sm text-muted">{peopleError}</p>
        <button type="button" className="btn-primary mt-4" onClick={() => load(limit)}>
          <RefreshIcon /> Try again
        </button>
      </div>
    );
  } else if (items.length === 0) {
    body = (
      <p className="px-4 py-8 text-sm text-muted">
        No chats match “{query.trim()}”. Check the spelling, or load more chats first.
      </p>
    );
  } else if (virtualize) {
    body = (
      <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
        {virtualizer.getVirtualItems().map((vi) => {
          const p = items[vi.index];
          return (
            <div
              key={p.id}
              data-index={vi.index}
              ref={virtualizer.measureElement}
              className="absolute left-0 top-0 w-full"
              style={{ transform: `translateY(${vi.start}px)` }}
            >
              <PersonRow p={p} onClick={() => onSelect(p)} />
            </div>
          );
        })}
      </div>
    );
  } else {
    body = (
      <ul>
        {items.map((p) => (
          <li key={p.id}>
            <PersonRow p={p} onClick={() => onSelect(p)} />
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="px-3 pb-2 pt-3">
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <input
            id="people-search"
            type="search"
            aria-label="Search chats"
            className="field pl-9 pr-8"
            placeholder="Search chats"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query ? (
            <button
              type="button"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted hover:text-ink"
              onClick={() => setQuery('')}
              aria-label="Clear search"
            >
              <XIcon className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
      </div>

      <div ref={parentRef} className="min-h-0 flex-1 overflow-auto px-1" aria-busy={loadingPeople}>
        {body}
        {canLoadMore && !virtualize ? (
          <div className="px-2 py-3">
            <button
              type="button"
              className="btn-quiet w-full justify-center"
              onClick={loadMore}
              disabled={loadingPeople}
            >
              {loadingPeople ? 'Loading more chats…' : 'Load more chats'}
            </button>
          </div>
        ) : null}
      </div>

      {showHelp ? <Troubleshoot /> : null}
      <footer className="flex items-center gap-2 border-t border-line px-3 py-2 text-xs text-muted">
        <span className="tabular flex-1" aria-live="polite">
          {loadingPeople
            ? 'Loading chats…'
            : `${people.length} ${people.length === 1 ? 'chat' : 'chats'}`}
        </span>
        {canLoadMore && virtualize ? (
          <button type="button" className="btn-quiet text-xs" onClick={loadMore}>
            Load more
          </button>
        ) : null}
        <button
          type="button"
          className="btn-quiet text-xs"
          onClick={() => load(limit)}
          disabled={loadingPeople}
        >
          <RefreshIcon className="h-3.5 w-3.5" /> Reload
        </button>
        <button
          type="button"
          className="btn-quiet text-xs"
          aria-expanded={showHelp}
          onClick={() => setShowHelp((v) => !v)}
        >
          {showHelp ? 'Hide help' : 'Having trouble?'}
        </button>
      </footer>
    </div>
  );
}
