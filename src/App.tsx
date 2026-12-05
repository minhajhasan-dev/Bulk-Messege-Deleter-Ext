import React, { useEffect } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import PeopleList from './pages/PeopleList';
import ConversationActions from './pages/ConversationActions';
import { DEBUG_STORAGE_KEY, useAppStore } from './store/appStore';
import { storageGet } from './extension/shared/extensionApi';
import initRunPersistence from './run/setup';
import { runCounts } from './logic/runMachine';
import Avatar from './components/Avatar';
import { ChevronLeftIcon } from './components/icons';

/** Banner on the chat list when a run elsewhere is still going or paused. */
function RunBanner() {
  const { run, selectedPerson, people, setSelectedPerson } = useAppStore();
  if (!run || selectedPerson || (run.state !== 'running' && run.state !== 'paused')) return null;
  const conv = run.conversations[0];
  if (!conv) return null;
  const c = runCounts(run);
  const what = run.mode === 'live' ? 'Deleting' : 'Checking';
  const status =
    run.state === 'running'
      ? `${what} messages with ${conv.name}: ${c.total - c.pending - c.inflight} of ${c.total}.`
      : `${what} messages with ${conv.name} is paused.`;
  const person = people.find((p) => p.id === conv.threadId);
  return (
    <div className="flex items-center gap-2 border-b border-line bg-white px-3 py-2 text-xs">
      <span className="flex-1">{status}</span>
      <button
        type="button"
        className="btn-quiet text-xs"
        onClick={() =>
          setSelectedPerson(
            person ?? {
              id: conv.threadId,
              threadId: conv.threadId,
              name: conv.name,
              href: conv.href,
            },
          )
        }
      >
        Open
      </button>
    </div>
  );
}

function App() {
  const { selectedPerson, setSelectedPerson, account } = useAppStore();
  const reduceMotion = useReducedMotion();
  const offset = reduceMotion ? 0 : 16;
  const transition = { duration: reduceMotion ? 0 : 0.16 };

  useEffect(() => {
    storageGet(DEBUG_STORAGE_KEY).then((v) => {
      if (typeof v === 'boolean') useAppStore.setState({ debug: v });
    });
    initRunPersistence();
  }, []);

  return (
    <div className="flex h-full min-w-[280px] flex-col">
      <header className="flex items-center gap-2.5 border-b border-line bg-paper px-3 py-2.5">
        {selectedPerson ? (
          <>
            <button
              type="button"
              className="btn-quiet -ml-1.5 px-1"
              onClick={() => setSelectedPerson(null)}
              aria-label="Back to chats"
            >
              <ChevronLeftIcon className="h-5 w-5" />
            </button>
            <Avatar name={selectedPerson.name} url={selectedPerson.avatarUrl} />
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-[15px] font-semibold leading-tight">
                {selectedPerson.name}
              </h1>
              <p className="text-xs text-muted">Choose which of your messages to remove</p>
            </div>
          </>
        ) : (
          <>
            {account?.avatarUrl ? (
              <Avatar name={account.name ?? 'You'} url={account.avatarUrl} />
            ) : null}
            <div className="min-w-0 flex-1">
              <h1 className="text-[15px] font-semibold leading-tight">Your chats</h1>
              <p className="truncate text-xs text-muted">
                {account?.name
                  ? `Signed in as ${account.name}. Pick a chat to clean up.`
                  : 'Pick a chat to clean up.'}
              </p>
            </div>
          </>
        )}
      </header>
      <RunBanner />
      <main className="min-h-0 flex-1">
        <AnimatePresence mode="wait" initial={false}>
          {!selectedPerson ? (
            <motion.div
              key="people"
              className="h-full"
              initial={{ opacity: 0, x: -offset }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: offset }}
              transition={transition}
            >
              <PeopleList onSelect={(p) => setSelectedPerson(p)} />
            </motion.div>
          ) : (
            <motion.div
              key={`chat-${selectedPerson.id}`}
              className="h-full"
              initial={{ opacity: 0, x: offset }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -offset }}
              transition={transition}
            >
              <ConversationActions />
            </motion.div>
          )}
        </AnimatePresence>
      </main>
    </div>
  );
}

export default App;
