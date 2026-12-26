// Board Tab — Service Worker (MV3)
// Handles: Quick Save shortcut, context menu registration, message routing, alarms.

import { syncAlarms, ring, answer, countOpens } from '../modules/alarms.js';
import { findUpdate, showUpdate } from '../modules/release.js';

chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === 'update') findUpdate().catch(() => {}); // no internet: the next hour tries again
  else ring(name);
});
chrome.notifications.onClicked.addListener((id) => id === 'update' ? showUpdate() : answer(id));

// Chrome may forget alarms when it closes, and an update clears them
const startAlarms = () => {
  syncAlarms();
  chrome.alarms.create('update', { delayInMinutes: 1, periodInMinutes: 60 });
};
chrome.runtime.onStartup.addListener(startAlarms);

// ─────────────────────────────────────────────
// Install — register context menus
// ─────────────────────────────────────────────
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  startAlarms();
  chrome.contextMenus.create({
    id: 'bt-open-incognito',
    title: 'Open in Incognito',
    contexts: ['link', 'page']
  });

  chrome.contextMenus.create({
    id: 'bt-quick-save-page',
    title: 'Quick Save to Board Tab',
    contexts: ['page', 'frame']
  });

  chrome.contextMenus.create({
    id: 'bt-side-panel',
    title: 'Open Board Tab beside this page',
    contexts: ['page', 'frame']
  });

  if (reason !== 'update') return;
  // While an update restarted us, Chrome put its own page into every new tab
  for (const { id, url } of await chrome.tabs.query({})) if (url === 'chrome://newtab/') chrome.tabs.update(id, { url });
});

// ─────────────────────────────────────────────
// Context menu clicks
// ─────────────────────────────────────────────
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'bt-open-incognito') {
    const url = info.linkUrl || info.pageUrl;
    if (url) chrome.windows.create({ url, incognito: true });
  }

  if (info.menuItemId === 'bt-quick-save-page') {
    _dispatchQuickSave(tab);
  }

  if (info.menuItemId === 'bt-side-panel') chrome.sidePanel.open({ windowId: tab.windowId });
});

// ─────────────────────────────────────────────
// Keyboard shortcut
// ─────────────────────────────────────────────
chrome.commands.onCommand.addListener((command) => {
  if (command === 'quick-save') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0]) _dispatchQuickSave(tabs[0]);
    });
  }
});

// ─────────────────────────────────────────────
// Quick Save dispatch
// Try to message the new tab page; if not open, open popup window.
// ─────────────────────────────────────────────
function _dispatchQuickSave(tab) {
  const payload = {
    type: 'QUICK_SAVE',
    tab: {
      title: tab.title,
      url: tab.url,
      favIconUrl: tab.favIconUrl || ''
    }
  };

  // Find any open new tab page
  chrome.tabs.query({ url: chrome.runtime.getURL('newtab/index.html') }, (ntTabs) => {
    if (ntTabs && ntTabs.length > 0) {
      chrome.tabs.sendMessage(ntTabs[0].id, payload);
    } else {
      // Open popup window with the quick save picker
      const w = 360;
      const h = 480;
      chrome.windows.create({
        url: chrome.runtime.getURL('popup/quick-save-picker.html') +
             '?title=' + encodeURIComponent(payload.tab.title) +
             '&url='   + encodeURIComponent(payload.tab.url) +
             '&fav='   + encodeURIComponent(payload.tab.favIconUrl) +
             (tab.id != null ? '&tabId=' + tab.id : ''),
        type: 'popup',
        width: w + 40,
        height: h + 160
      });
    }
  });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'LINKS_OPENED') countOpens(msg.urls).finally(sendResponse); // the answer keeps this awake until it is written
  else sendResponse({});
  return true;
});
