// Board Tab — Alarms
// Focus timers and link reminders. Chrome rings these even when no Board Tab page is open.
// What is stored decides, the alarms only follow it. Also runs in the background, so nothing here may touch a page.

import { DB } from '../db/indexeddb.js';

/** Make Chrome's alarms match the running timers and the reminders still to come; one that is overdue rings now. Call after any change to them, and when the browser starts. */
export async function syncAlarms() {
  const wanted = new Map();
  for (const card of (await DB.settings.get('cards')) || []) {
    if (!card.trashed_at && card.endsAt > Date.now()) wanted.set(`timer:${card.id}`, card.endsAt);
  }
  for (const { id, at, rung } of (await DB.settings.get('reminders')) || []) if (!rung) wanted.set(`reminder:${id}`, at);

  const stale = (await chrome.alarms.getAll()).filter(a => a.name !== 'update' && wanted.get(a.name) !== a.scheduledTime);
  await Promise.all(stale.map(a => chrome.alarms.clear(a.name)));
  await Promise.all([...wanted].map(([name, when]) => chrome.alarms.create(name, { when })));
}

/** Runs in the background when an alarm goes off. */
export async function ring(name) {
  const [kind, id] = name.split(/:(.*)/s);
  if (kind === 'timer') {
    const card = ((await DB.settings.get('cards')) || []).find(c => c.id === id);
    if (card) notify(name, card.title, 'Time is up. Take a short break.');
  }
  if (kind === 'reminder') {
    await DB.settings.update('reminders', all => (all || []).map(r => r.id === id ? { ...r, rung: true } : r));
    const reminder = (await getReminders()).find(r => r.id === id);
    if (reminder) notify(name, reminder.title, 'You asked for a reminder. Click to open the page.', true);
  }
}

/** Runs in the background when a notification is clicked. */
export async function answer(name) {
  chrome.notifications.clear(name);
  const reminder = (await getReminders()).find(r => `reminder:${r.id}` === name);
  if (!reminder) return;
  await openTab(reminder.url);
  await countOpens([reminder.url]);
}

// ─────────────────────────────────────────────
// Reminders: the setting "reminders" is [{ id of the link, at, rung }], at most one for each link
// ─────────────────────────────────────────────

/** Set the reminder of a link, or remove it with null. */
export async function putReminder(id, reminder) {
  await DB.settings.update('reminders', all => [...(all || []).filter(r => r.id !== id), ...(reminder ? [reminder] : [])]);
  if (!reminder) chrome.notifications.clear(`reminder:${id}`);
  await syncAlarms();
}

/** Reminders with the title and address of their link, soonest first. Links that are deleted or in Trash are left out. */
export async function getReminders() {
  const all = (await DB.settings.get('reminders')) || [];
  if (!all.length) return [];
  const own = new Map((await DB.bookmarks.getAllActive()).map(bk => [bk.id, bk]));
  const found = await Promise.all(all.map(async (reminder) => {
    const link = own.get(reminder.id) || (await chrome.bookmarks.get(reminder.id).catch(() => []))[0];
    return link && { ...reminder, title: link.title || link.url, url: link.url };
  }));
  return found.filter(Boolean).sort((a, b) => a.at - b.at);
}

// ─────────────────────────────────────────────
// Opened links: the setting "link_opens" is { since, urls: { address: [times, last time] } }. It never leaves this computer.
// ─────────────────────────────────────────────

/** One spelling for an address, as a browser link shows it. */
export function urlKey(url) {
  try { return new URL(url).href; } catch { return url; }
}

export async function countOpens(urls) {
  const now = Date.now();
  const opened = new Set(urls.map(urlKey));
  await DB.settings.update('link_opens', (opens) => {
    const { since = now, urls: counts = {} } = opens || {};
    for (const url of opened) counts[url] = [(counts[url]?.[0] || 0) + 1, now];
    return { since, urls: counts };
  });
  // A reminder that rang is done once its link is open
  for (const { id, rung, url } of await getReminders()) if (rung && opened.has(urlKey(url))) await putReminder(id, null);
}

/** Open a page after a click on a notification, in front of whatever the person is doing. */
export async function openTab(url) {
  const tab = await chrome.tabs.create({ url }).catch(() => null);
  if (tab) await chrome.windows.update(tab.windowId, { focused: true });
  else await chrome.windows.create({ url }); // no window open
}

export function notify(id, title, message, requireInteraction = false) {
  chrome.notifications.create(id, { type: 'basic', iconUrl: chrome.runtime.getURL('icons/icon128.png'), title, message, requireInteraction });
}
