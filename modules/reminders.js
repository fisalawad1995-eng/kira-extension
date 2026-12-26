// Board Tab — Reminders and Opened Links, the part inside a page. The background part is alarms.js.

import { DB } from '../db/indexeddb.js';
import { openMenu } from './boards.js';
import { offerUndo } from './undo.js';
import { putReminder } from './alarms.js';

/** The choices of the Remind Me menu. */
export function remindTimes(now = new Date()) {
  const at = (days, hour) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour).getTime();
  const tooLate = now.getHours() * 60 + now.getMinutes() > 19 * 60 + 30;
  return [
    tooLate ? { label: 'In 1 hour', at: now.getTime() + 3_600_000 } : { label: 'Tonight', at: at(0, 20) },
    { label: 'Tomorrow', at: at(1, 9) },
    { label: 'Next week', at: at(7, 9) }
  ];
}

/** "8:00 PM" today, "Sun 9:00 AM" this week, "Jan 9, 9:00 AM" later. */
export function timeText(at) {
  const date = new Date(at);
  const time = { hour: 'numeric', minute: '2-digit' };
  if (date.toDateString() === new Date().toDateString()) return date.toLocaleTimeString([], time);
  const near = Math.abs(at - Date.now()) < 6 * 86_400_000;
  return date.toLocaleString([], { ...(near ? { weekday: 'short' } : { month: 'short', day: 'numeric' }), ...time });
}

export async function openRemindMenu(x, y, { id, title }) {
  const old = ((await DB.settings.get('reminders')) || []).find(r => r.id === id) || null;
  openMenu(x, y, [
    ...remindTimes().map(({ label, at }) => ({
      label: `${label} · ${timeText(at)}`,
      fn: () => change(id, { id, at, rung: false }, old, `Reminder for "${title}": ${timeText(at)}`)
    })),
    ...(old ? [{ label: `Remove Reminder (${timeText(old.at)})`, fn: () => removeReminder(old) }] : [])
  ]);
}

export const removeReminder = ({ id, at, rung }) => change(id, null, { id, at, rung }, 'Reminder removed');

async function change(id, reminder, old, text) {
  await putReminder(id, reminder);
  offerUndo(text, () => putReminder(id, old));
  window.dispatchEvent(new CustomEvent('boardtab:tasks'));
}

/** Tell the background that links were opened. It does the counting, because this page may be gone a moment later. */
export const linksOpened = (urls) => { chrome.runtime.sendMessage({ type: 'LINKS_OPENED', urls }).catch(() => {}); };

/** Notice clicks on saved links, also with the middle button or Ctrl. */
export function watchOpens() {
  const onClick = (e) => {
    const link = e.button < 2 && !e.defaultPrevented && e.target.closest('a.bookmark-link-content, a.search-result-item, a.review-open');
    if (link) linksOpened([link.href]);
  };
  document.addEventListener('click', onClick);
  document.addEventListener('auxclick', onClick);
}
