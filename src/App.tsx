import React, { useCallback, useEffect, useMemo } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import PeopleList from './pages/PeopleList';
import ConversationActions from './pages/ConversationActions';
import { DEBUG_STORAGE_KEY, useAppStore } from './store/appStore';
import { getActiveTab, sendToTab, storageGet } from './extension/shared/extensionApi';

function App() {
  const { selectedPerson, debug, setDebug, addLog } = useAppStore();

  const title = useMemo(() => 'Bulk Message Deleter', []);

  useEffect(() => {
    storageGet(DEBUG_STORAGE_KEY).then((v) => {
      if (typeof v === 'boolean') useAppStore.setState({ debug: v });
    });
  }, []);

  // Debug: run every selector against the current page; results go to the page console.
  const onProbe = useCallback(async () => {
    const tab = await getActiveTab();
    if (!tab) return;
    const res = await sendToTab(tab.id, { type: 'probe', debug: true }, { timeoutMs: 10_000 });
    const message = res.ok
      ? `probe: ${Object.entries(res.data.hits)
          .map(([k, n]) => `${k}=${n}`)
          .join(' ')}`
      : `probe failed: ${res.error} — ${res.detail}`;
    addLog({ ts: Date.now(), level: res.ok ? 'info' : 'warn', message });
    // eslint-disable-next-line no-console
    console.log('[BMD] probe', res);
  }, [addLog]);

  return (
    <div className="w-[380px] h-[600px] flex flex-col">
      <div className="px-3 py-2 border-b bg-white sticky top-0 z-10">
        <div className="flex items-center justify-between">
          <div className="text-lg font-bold">{title}</div>
          <div className="flex items-center gap-2 text-[11px] text-gray-600">
            {debug ? (
              <button type="button" className="px-1.5 py-0.5 border rounded" onClick={onProbe}>
                Probe
              </button>
            ) : null}
            <label htmlFor="bmd-debug" className="flex items-center gap-1">
              <input
                id="bmd-debug"
                type="checkbox"
                checked={debug}
                onChange={(e) => setDebug(e.target.checked)}
              />
              Debug
            </label>
          </div>
        </div>
        <div className="text-[11px] text-gray-500">
          {debug ? 'Debug on: adapter output is in the Messenger tab console' : 'Side panel'}
        </div>
      </div>
      <div className="flex-1 overflow-hidden">
        <AnimatePresence mode="wait">
          {!selectedPerson ? (
            <motion.div
              key="people"
              initial={{ opacity: 0, x: 10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -10 }}
              transition={{ duration: 0.18 }}
              className="h-full"
            >
              <PeopleList onSelect={(p) => useAppStore.getState().setSelectedPerson(p)} />
            </motion.div>
          ) : (
            <motion.div
              key="actions"
              initial={{ opacity: 0, x: 10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -10 }}
              transition={{ duration: 0.18 }}
              className="h-full"
            >
              <ConversationActions />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      {selectedPerson ? (
        <div className="px-3 py-2 border-t bg-white text-right">
          <button
            type="button"
            className="text-xs text-blue-600 hover:underline"
            onClick={() => useAppStore.getState().setSelectedPerson(null)}
          >
            Back to People
          </button>
        </div>
      ) : null}
    </div>
  );
}

export default App;
