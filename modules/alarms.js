// Board Tab — Alarms
// Chrome rings these even when no Board Tab page is open. What is stored decides, the alarms only follow it.

import { DB } from '../db/indexeddb.js';

/** Make Chrome's alarms match the running timers. Call after any change to them, and when the browser starts. */
export async function syncAlarms() {
  const wanted = new Map();
  for (const card of (await DB.settings.get('cards')) || []) {
    if (!card.trashed_at && card.endsAt > Date.now()) wanted.set(`timer:${card.id}`, card.endsAt);
  }

  const stale = (await chrome.alarms.getAll()).filter(a => wanted.get(a.name) !== a.scheduledTime);
  await Promise.all(stale.map(a => chrome.alarms.clear(a.name)));
  await Promise.all([...wanted].map(([name, when]) => chrome.alarms.create(name, { when })));
}

/** Runs in the background when an alarm goes off. */
export async function ring(name) {
  const [kind, id] = name.split(/:(.*)/s);
  if (kind === 'timer') {
    const card = ((await DB.settings.get('cards')) || []).find(c => c.id === id);
    if (card) _notify(name, card.title, 'Time is up. Take a short break.');
  }
}

function _notify(id, title, message) {
  chrome.notifications.create(id, { type: 'basic', iconUrl: chrome.runtime.getURL('icons/icon128.png'), title, message });
}
