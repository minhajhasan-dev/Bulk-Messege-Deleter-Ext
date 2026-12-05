/* global chrome */
// Service worker: kept thin on purpose. It only makes the side panel available. All run state
// lives in the side panel, and the panel talks to the content script directly, so this worker
// dying mid-run loses nothing.

// Clicking the toolbar icon opens the side panel.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && tab.url) {
    try {
      const u = new URL(tab.url);
      const host = u.hostname;
      if (/messenger\.com$/.test(host) || /facebook\.com$/.test(host)) {
        chrome.sidePanel
          .setOptions({
            tabId,
            path: 'index.html',
            enabled: true,
          })
          .catch(() => {});
      }
    } catch {
      // ignore
    }
  }
});
