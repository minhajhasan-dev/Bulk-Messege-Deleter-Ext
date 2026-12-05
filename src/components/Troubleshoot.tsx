import React, { useCallback, useState } from 'react';
import { sendToTab } from '../extension/shared/extensionApi';
import type { ProbeReport } from '../extension/shared/protocol';
import { messengerTab } from '../run/steps';
import { useAppStore } from '../store/appStore';

/** Plain names for the page parts the extension looks for (keys of SELECTORS). */
const PART_NAMES: Record<string, string> = {
  conversationList: 'Chat list',
  conversationRow: 'Chats',
  conversationLink: 'Chat links',
  conversationName: 'Chat names',
  conversationAvatar: 'Chat pictures',
  messagePane: 'Open chat',
  messageRow: 'Message rows',
  timeSeparator: 'Date dividers',
  messageText: 'Message text',
  youSentLabel: '“You sent” labels',
  accountAvatar: 'Your picture',
};

export default function Troubleshoot() {
  const { debug, setDebug } = useAppStore();
  const [report, setReport] = useState<ProbeReport | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const onCheck = useCallback(async () => {
    setStatus('Checking…');
    setReport(null);
    const tab = await messengerTab();
    if (!tab.ok) {
      setStatus(tab.detail);
      return;
    }
    const res = await sendToTab(tab.tabId, { type: 'probe', debug: true }, { timeoutMs: 10_000 });
    if (!res.ok) {
      setStatus(res.detail);
      return;
    }
    setReport(res.data);
    setStatus(null);
  }, []);

  const onCopy = useCallback(async () => {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      setStatus('Report copied.');
    } catch {
      setStatus('Couldn’t copy. Select the list and copy it by hand.');
    }
  }, [report]);

  return (
    <div className="space-y-3 border-t border-line bg-white px-3 py-3 text-xs">
      <label htmlFor="debug-mode" className="flex items-start gap-2">
        <input
          id="debug-mode"
          type="checkbox"
          className="mt-0.5 accent-pine"
          checked={debug}
          onChange={(e) => setDebug(e.target.checked)}
        />
        <span>
          <span className="block font-medium text-ink">Debug mode</span>
          <span className="text-muted">
            Logs what the extension finds to the Messenger tab’s console and outlines it on the
            page.
          </span>
        </span>
      </label>

      <div>
        <p className="text-muted">
          If chats or messages don’t show up, Messenger may have changed its page. Check which parts
          the extension can find, then send the report to the developer. Open a chat in Messenger
          first so its messages can be checked too.
        </p>
        <div className="mt-2 flex gap-2">
          <button type="button" className="btn-quiet -ml-2 text-xs" onClick={onCheck}>
            Check page
          </button>
          {report ? (
            <button type="button" className="btn-quiet text-xs" onClick={onCopy}>
              Copy report
            </button>
          ) : null}
        </div>
      </div>

      {status ? <p className="text-muted">{status}</p> : null}
      {report ? (
        <ul className="grid grid-cols-2 gap-x-3 gap-y-0.5">
          {Object.entries(PART_NAMES).map(([key, label]) => {
            const n = report.hits[key] ?? 0;
            return (
              <li key={key} className="flex justify-between gap-2">
                <span className="text-muted">{label}</span>
                <span className={`tabular ${n === 0 ? 'font-semibold text-rasp' : 'text-ink'}`}>
                  {n === 0 ? 'not found' : n}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
