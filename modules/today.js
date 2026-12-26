// Board Tab — Today Card
// What needs attention now: reminders, open tasks, the most used links, and one link at a time that is not used any more.

import { DB } from '../db/indexeddb.js';
import { createFaviconImg, pageOptions } from './boards.js';
import { getReminders, urlKey } from './alarms.js';
import { removeReminder, timeText } from './reminders.js';
import { offerUndo, trackLinks } from './undo.js';

const SHOW = 5; // rows in each part
const DAY = 86_400_000;
const UNUSED_DAYS = 90;

const _refresh = () => window.dispatchEvent(new CustomEvent('boardtab:refresh'));

export function buildToday(body) {
  let count = 0;
  const draw = async () => {
    const thisDraw = ++count;
    const own = await DB.bookmarks.getAllActive();
    const opens = await DB.settings.get('link_opens');
    const parts = (await Promise.all([_reminders(), _tasks(), _mostUsed(own, opens), _unused(own, opens)])).filter(Boolean);
    if (thisDraw !== count) return; // a newer one is on its way
    const pressed = body.contains(document.activeElement) && document.activeElement.dataset.act;
    body.replaceChildren(...parts);
    if (pressed) body.querySelector(`[data-act="${pressed}"]`)?.focus(); // so Keep, Keep, Keep works from the keyboard
  };
  window.addEventListener('boardtab:tasks', draw);
  // A reminder comes due, a new day starts. Not while something in the card is in use.
  setInterval(() => { if (body.isConnected && !body.contains(document.activeElement)) draw(); }, 60_000);
  return draw;
}

function _el(tag, className, text = '') {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}

function _part(title, rows, className = '') {
  const part = _el('section', `today-part ${className}`);
  part.append(_el('h4', 'today-heading', title), ...rows);
  return part;
}

function _button(text, act, fn) {
  const button = _el('button', 'scratchpad-mini-btn', text);
  button.dataset.act = act;
  button.addEventListener('click', fn);
  return button;
}

function _linkRow({ title, url }, ...extra) {
  const row = _el('div', 'today-row');
  const link = _el('a', 'bookmark-link-content');
  link.href = url;
  link.title = url;
  link.append(createFaviconImg(url), _el('span', 'bookmark-title', title || url));
  row.append(link, ...extra);
  return row;
}

async function _reminders() {
  const reminders = await getReminders();
  if (!reminders.length) return _part('Reminders', [_el('p', 'today-hint', 'Right-click a link and choose Remind Me.')]);
  return _part('Reminders', reminders.slice(0, SHOW).map((reminder) => {
    const due = reminder.at <= Date.now();
    const remove = _button('✖', 'remove', () => removeReminder(reminder));
    remove.setAttribute('aria-label', 'Remove reminder');
    remove.title = 'Remove reminder';
    const row = _linkRow(reminder, _el('span', 'today-time', due ? 'Now' : timeText(reminder.at)), remove);
    row.classList.toggle('due', due);
    return row;
  }).concat(_more(reminders)));
}

const _more = (all) => all.length > SHOW ? [_el('p', 'today-hint', `and ${all.length - SHOW} more`)] : [];

/** Open tasks of Daily Tasks and of every to-do card. */
async function _tasks() {
  const lists = [{
    items: (await DB.settings.get('scratchpad_todos')) || [],
    edit: (change) => DB.settings.update('scratchpad_todos', items => change(items || []))
  }];
  for (const { id, type, items, trashed_at } of (await DB.settings.get('cards')) || []) {
    if (type !== 'todo' || trashed_at) continue;
    lists.push({ items, edit: (change) => DB.settings.update('cards', cards => cards.map(c => c.id === id ? { ...c, items: change(c.items) } : c)) });
  }
  const open = lists.flatMap(({ items, edit }) => items.filter(t => !t.done).map(task => ({ task, edit })));
  if (!open.length) return null;

  const rows = open.slice(0, SHOW).map(({ task, edit }) => {
    const setDone = async (done) => {
      await edit(items => items.map(t => t.id === task.id ? { ...t, done } : t));
      _refresh();
      window.dispatchEvent(new CustomEvent('boardtab:tasks'));
    };
    const label = _el('label', 'scratchpad-todo-label');
    const box = _el('input', 'scratchpad-todo-check');
    box.type = 'checkbox';
    box.addEventListener('change', async () => {
      await setDone(true);
      offerUndo(`Done: ${task.text}`, () => setDone(false));
    });
    label.append(box, _el('span', 'scratchpad-todo-text', task.text));
    return label;
  });
  return _part(`Tasks left: ${open.length}`, [...rows, ..._more(open)]);
}

async function _mostUsed(own, opens) {
  const titles = new Map([...await chrome.bookmarks.search({}), ...own].filter(l => l.url).map(l => [urlKey(l.url), l.title]));
  const top = Object.entries(opens?.urls || {})
    .filter(([url]) => titles.has(url))
    .sort(([, a], [, b]) => b[0] - a[0] || b[1] - a[1])
    .slice(0, SHOW);
  return top.length ? _part('Most used', top.map(([url]) => _linkRow({ title: titles.get(url), url }))) : null;
}

/** Links of your boards that were not opened for a long time, the oldest one with its choices. */
async function _unused(own, opens) {
  const since = opens?.since ?? Date.now();
  // Nobody counted before "since", so an older link gets its full time from there
  const lastUsed = (bk) => Math.max(since, bk.created_at || 0, bk.kept_at || 0, opens?.urls[urlKey(bk.url)]?.[1] || 0);
  if (Date.now() - since < UNUSED_DAYS * DAY) {
    const date = new Date(since + UNUSED_DAYS * DAY).toLocaleDateString([], { month: 'long', day: 'numeric' });
    return _part('Clean up', [_el('p', 'today-hint', `Links you do not open for ${UNUSED_DAYS} days will show here from ${date}.`)]);
  }
  const unused = own.filter(bk => Date.now() - lastUsed(bk) > UNUSED_DAYS * DAY)
    .sort((a, b) => lastUsed(a) - lastUsed(b) || a.created_at - b.created_at);
  if (!unused.length) return null;

  const [link] = unused;
  const act = async (text, change) => {
    await trackLinks(`"${link.title}" ${text}`, [link.id], change);
    _refresh();
  };
  const keep = () => DB.bookmarks.updateMany([link.id], bk => { bk.kept_at = Date.now(); });
  const move = _el('select', 'scratchpad-mini-btn');
  move.setAttribute('aria-label', 'Move to');
  move.append(new Option('Move to…', ''), ...await pageOptions());
  move.addEventListener('change', () => act('moved', async () => { await DB.bookmarks.moveMany([link.id], move.value); await keep(); }));
  const choices = _el('div', 'card-row');
  choices.append(
    _button('Keep', 'keep', () => act('kept', keep)),
    move,
    _button('Trash', 'trash', () => act('moved to Trash', () => DB.bookmarks.softDelete(link.id)))
  );
  return _part(`Not opened in ${UNUSED_DAYS} days: ${unused.length} link${unused.length === 1 ? '' : 's'}`, [_linkRow(link), choices], 'today-old');
}
