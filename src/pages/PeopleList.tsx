import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Fuse from 'fuse.js';
import { useVirtualizer } from '@tanstack/react-virtual';
import { motion, AnimatePresence } from 'framer-motion';
import { getActiveTab, sendToTab } from '../extension/shared/extensionApi';
import type { ConversationRecord } from '../extension/shared/protocol';
import { isMessengerUrl } from '../content/parse';
import { Person, useAppStore } from '../store/appStore';

const PAGE_SIZE = 100;
const MAX_SCROLLS_PER_PAGE = 20;
// Listing scrolls the chats list with paced waits; allow it far longer than a single action.
const LIST_TIMEOUT_MS = 120_000;

function toPerson(r: ConversationRecord): Person {
  return {
    id: r.threadId,
    threadId: r.threadId,
    name: r.name,
    href: r.href,
    lastActivityTs: r.lastActivityTs,
    unread: r.unread,
    hasAttachment: r.hasAttachment,
  };
}

function PersonRow({ p, onClick }: { p: Person; onClick: () => void }) {
  return (
    <motion.button
      layout
      type="button"
      onClick={onClick}
      className="w-full text-left px-2 py-2 hover:bg-gray-100 rounded flex items-center gap-2"
      whileHover={{ scale: 1.01 }}
    >
      {p.avatarUrl ? (
        <img alt="" src={p.avatarUrl} className="w-8 h-8 rounded-full" />
      ) : (
        <div className="w-8 h-8 rounded-full bg-gray-200" />
      )}
      <div className="flex-1 min-w-0">
        <div className="truncate font-medium">{p.name}</div>
        {p.lastActivityTs ? (
          <div className="text-[10px] text-gray-500">
            {new Date(p.lastActivityTs).toLocaleString()}
          </div>
        ) : null}
      </div>
      {p.hasAttachment ? <span className="text-[10px] text-gray-500">attachment</span> : null}
      {p.unread ? (
        <span className="text-[10px] px-1.5 py-0.5 bg-blue-600 text-white rounded">unread</span>
      ) : null}
    </motion.button>
  );
}

export default function PeopleList({ onSelect }: { onSelect: (p: Person) => void }) {
  const { people, setPeople, loadingPeople, setLoadingPeople, peopleError, setPeopleError } =
    useAppStore();
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const parentRef = useRef<HTMLDivElement | null>(null);
  const inflight = useRef(false);

  const load = useCallback(
    async (maxConversations: number) => {
      // One listing at a time: two would fight over the page's scroll position.
      if (inflight.current) return;
      inflight.current = true;
      setLoadingPeople(true);
      setPeopleError(null);
      try {
        const tab = await getActiveTab();
        if (!tab) {
          setPeopleError('No active tab found.');
          return;
        }
        if (tab.url !== null && !isMessengerUrl(tab.url)) {
          setPeopleError('Open facebook.com/messages or messenger.com in this tab, then reload.');
          return;
        }
        const { debug } = useAppStore.getState();
        const res = await sendToTab(
          tab.id,
          { type: 'getPeople', debug, maxConversations, maxScrolls: MAX_SCROLLS_PER_PAGE },
          { timeoutMs: LIST_TIMEOUT_MS },
        );
        if (debug) {
          // eslint-disable-next-line no-console
          console.log('[BMD] getPeople', res);
        }
        if (!res.ok) {
          setPeopleError(res.detail);
          return;
        }
        setPeople(res.data.map(toPerson));
        if (res.data.length === 0) {
          setPeopleError('No conversations found. Turn on Debug and check the page console.');
        }
      } finally {
        inflight.current = false;
        setLoadingPeople(false);
      }
    },
    [setLoadingPeople, setPeople, setPeopleError],
  );

  // Load once; coming back from a conversation keeps the list instead of re-scrolling the page.
  useEffect(() => {
    if (useAppStore.getState().people.length === 0) load(PAGE_SIZE);
  }, [load]);

  const onLoadMore = useCallback(() => {
    const next = limit + PAGE_SIZE;
    setLimit(next);
    load(next);
  }, [limit, load]);

  const fuse = useMemo(() => new Fuse(people, { keys: ['name'], threshold: 0.3 }), [people]);
  const items = useMemo(() => {
    if (!query) return people;
    return fuse.search(query).map((r) => r.item);
  }, [people, fuse, query]);

  const useVirtual = items.length > 50;

  // Always call the hook (rules-of-hooks); it only does work when the list is long.
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 56,
    overscan: 8,
    enabled: useVirtual,
  });
  const rowVirtualizer = useVirtual ? virtualizer : null;

  return (
    <div className="flex flex-col h-full">
      <div className="p-2">
        <input
          className="w-full border rounded px-2 py-1 text-sm"
          placeholder="Search people"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div ref={parentRef} className="flex-1 overflow-auto px-2">
        {useVirtual && rowVirtualizer ? (
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              width: '100%',
              position: 'relative',
            }}
          >
            <AnimatePresence initial={false}>
              {rowVirtualizer.getVirtualItems().map((vi) => {
                const p = items[vi.index];
                return (
                  <motion.div
                    key={p.id}
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.12 }}
                    data-index={vi.index}
                    ref={rowVirtualizer.measureElement}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${vi.start}px)`,
                    }}
                  >
                    <PersonRow p={p} onClick={() => onSelect(p)} />
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        ) : (
          <div className="space-y-1">
            {items.map((p) => (
              <PersonRow key={p.id} p={p} onClick={() => onSelect(p)} />
            ))}
          </div>
        )}
      </div>
      {peopleError ? <div className="p-2 text-xs text-red-600">{peopleError}</div> : null}
      <div className="p-2 flex items-center gap-2 text-xs">
        {loadingPeople ? <span className="text-gray-500">Loading…</span> : null}
        <button
          type="button"
          className="px-2 py-1 border rounded disabled:opacity-50"
          disabled={loadingPeople}
          onClick={() => load(limit)}
        >
          Reload
        </button>
        {people.length >= limit ? (
          <button
            type="button"
            className="px-2 py-1 border rounded disabled:opacity-50"
            disabled={loadingPeople}
            onClick={onLoadMore}
          >
            Load more
          </button>
        ) : null}
        <span className="ml-auto text-gray-500">{people.length} chats</span>
      </div>
    </div>
  );
}
