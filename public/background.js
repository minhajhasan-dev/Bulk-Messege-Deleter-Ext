/* global chrome */
// Service worker: only makes the side panel available. The panel talks to the Messenger tab
// directly, so nothing here sits on the message path.

// Clicking the toolbar icon opens the side panel. Without this, clicking the icon did nothing.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete' || !tab.url) return;
  try {
    const host = new URL(tab.url).hostname;
    if (/(^|\.)messenger\.com$/.test(host) || /(^|\.)facebook\.com$/.test(host)) {
      chrome.sidePanel.setOptions({ tabId, path: 'index.html', enabled: true }).catch(() => {});
    }
  } catch {
    // ignore unparsable URLs
  }
});
