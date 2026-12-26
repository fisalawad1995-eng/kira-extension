// Board Tab — Live Cards
// Cards that sit between the boards: to-do list, sticky note, focus timer, countdown, Today. All of them live in the setting "cards".

import { DB } from '../db/indexeddb.js';
import { buildCardColumn, applyColumnAccent, openMenu } from './boards.js';
import { askText } from './review.js';
import { offerUndo } from './undo.js';
import { syncAlarms } from './alarms.js';
import { buildToday } from './today.js';

const TIMER_MINUTES = [5, 15, 25, 45, 60];
const NOTE_SAVE_MS = 200;

// build(body, edit) fills an empty card once and returns draw(card), which runs on every refresh.
// Keeping the element is what lets someone go on typing while the boards around it are redrawn.
const TYPES = {
  todo: { icon: '✅', name: 'To-do List', fresh: { items: [] }, build: _buildTodo },
  note: { icon: '📝', name: 'Sticky Note', fresh: { text: '' }, build: _buildNote },
  timer: { icon: '⏱️', name: 'Focus Timer', fresh: { minutes: 25, endsAt: null, left: null }, build: _buildTimer },
  countdown: { icon: '📅', name: 'Countdown', fresh: { date: '' }, build: _buildCountdown },
  today: { icon: '☀️', name: 'Today', fresh: {}, build: buildToday }
};
export const CARD_TYPES = Object.entries(TYPES).map(([type, { icon, name }]) => ({ type, icon, name }));

const _built = new Map(); // card id → { el, draw }

const _refresh = () => window.dispatchEvent(new CustomEvent('boardtab:refresh'));

async function _edit(id, change) {
  const cards = await DB.settings.update('cards', all => (all || []).map(c => c.id === id ? { ...c, ...change(c) } : c));
  const card = cards.find(c => c.id === id);
  if (card) _built.get(id)?.draw(card);
  window.dispatchEvent(new CustomEvent('boardtab:tasks'));
}

/** Every card to show, as { id, el }. */
export async function buildCards() {
  const cards = ((await DB.settings.get('cards')) || []).filter(c => !c.trashed_at && TYPES[c.type]);
  return cards.map(card => {
    if (!_built.has(card.id)) _built.set(card.id, _build(card));
    const { el, draw } = _built.get(card.id);
    draw(card);
    return { id: card.id, el };
  });
}

function _build({ id, type }) {
  let card;
  const edit = (change) => _edit(id, change);
  const el = buildCardColumn(id, () => ({
    onRename: () => askText({ title: 'Rename Card', value: card.title, onSave: title => edit(() => ({ title })) }),
    currentAccent: card.accent,
    onSelectAccent: (accent) => edit(() => ({ accent })),
    deleteLabel: 'Delete Card',
    onDelete: async () => {
      await setCardTrashed(id, true);
      offerUndo(`"${card.title}" moved to Trash`, () => setCardTrashed(id, false));
      _refresh();
    }
  }));
  const drawBody = TYPES[type].build(el.querySelector('.card-body'), edit);
  return {
    el,
    draw(latest) {
      card = latest;
      el.querySelector('.board-header-title').textContent = card.title;
      applyColumnAccent(el, card.accent);
      drawBody(card);
    }
  };
}

export async function setCardTrashed(id, trashed) {
  await _edit(id, () => ({ trashed_at: trashed ? Date.now() : null }));
  await syncAlarms();
}

export const getTrashedCards = async () => ((await DB.settings.get('cards')) || []).filter(c => c.trashed_at);
export const deleteCard = (id) => DB.settings.update('cards', cards => cards.filter(c => c.id !== id));

/** The Today card comes by itself once, as soon as there is a board. After that it is an ordinary card: deleted means deleted. */
export async function addTodayOnce() {
  if (await DB.settings.get('today_added') || !(await DB.boards.getAll()).length) return;
  await DB.settings.set('today_added', true);
  const id = 'card_today'; // fixed, so two pages that start together do not add two
  await DB.settings.update('cards', cards => [...(cards || []).filter(c => c.id !== id), _newCard(id, 'today', TYPES.today.name)]);
}

const _newCard = (id, type, title) => ({ id, type, title, accent: null, ...TYPES[type].fresh });

/** The menu under the + Card button. */
export function openCardMenu(button) {
  const { left, bottom } = button.getBoundingClientRect();
  openMenu(left, bottom + 6, CARD_TYPES.map(({ type, icon, name }) => ({ label: `${icon}  ${name}`, fn: () => addCard(type) })));
}

export function addCard(type) {
  const add = async (title) => {
    const id = `card_${crypto.randomUUID()}`;
    await DB.settings.update('cards', cards => [...(cards || []), _newCard(id, type, title)]);
    // Once it is on the page: show it, and be ready to type
    window.addEventListener('boardtab:rendered', () => {
      const el = _built.get(id)?.el;
      el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      el?.querySelector('.card-body :is(input, textarea)')?.focus();
    }, { once: true });
    _refresh();
  };
  if (type === 'countdown') askText({ title: 'New Countdown', label: 'What are you counting down to?', placeholder: 'e.g. Holiday', onSave: add });
  else add(TYPES[type].name);
}

// ─────────────────────────────────────────────
// To-do list
// ─────────────────────────────────────────────

/** Task rows, for cards and for Daily Tasks. edit(items => items) changes the latest list, saves it and draws again. */
export function drawTodos(list, items, edit) {
  list.replaceChildren(...items.map((item, i) => {
    const row = document.createElement('div');
    row.className = 'scratchpad-todo-item' + (item.done ? ' done' : '');
    const label = document.createElement('label');
    label.className = 'scratchpad-todo-label';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'scratchpad-todo-check';
    box.checked = item.done;
    box.addEventListener('change', () => edit(all => all.map(t => t.id === item.id ? { ...t, done: box.checked } : t)));
    const text = document.createElement('span');
    text.className = 'scratchpad-todo-text';
    text.textContent = item.text;
    label.append(box, text);
    const remove = document.createElement('button');
    remove.className = 'scratchpad-todo-del';
    remove.title = 'Remove task';
    remove.textContent = '✖';
    remove.addEventListener('click', async () => {
      await edit(all => all.filter(t => t.id !== item.id));
      offerUndo('Task removed', () => edit(all => all.toSpliced(i, 0, item)));
    });
    row.append(label, remove);
    return row;
  }));
}

export const newTodo = (text) => ({ id: `todo_${crypto.randomUUID()}`, text, done: false });

function _buildTodo(body, edit) {
  body.innerHTML = `
    <input type="text" class="scratchpad-todo-input" placeholder="Add a task and press Enter…" autocomplete="off">
    <div class="scratchpad-todo-list"></div>`;
  const [input, list] = body.children;
  const editItems = (change) => edit(card => ({ items: change(card.items) }));
  input.addEventListener('keydown', (e) => {
    const text = input.value.trim();
    if (e.key !== 'Enter' || !text) return;
    input.value = '';
    editItems(items => [...items, newTodo(text)]);
  });
  return (card) => drawTodos(list, card.items, editItems);
}

// ─────────────────────────────────────────────
// Sticky note
// ─────────────────────────────────────────────
function _buildNote(body, edit) {
  const area = document.createElement('textarea');
  area.className = 'card-note';
  area.placeholder = 'Write anything… (saved as you type)';
  body.append(area);
  let timer = null; // set while the newest words are not saved yet
  area.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => { timer = null; edit(() => ({ text: area.value })); }, NOTE_SAVE_MS);
  });
  return (card) => { if (!timer && area.value !== card.text) area.value = card.text; };
}

// ─────────────────────────────────────────────
// Focus timer
// ─────────────────────────────────────────────
function _buildTimer(body, edit) {
  body.innerHTML = `
    <div class="card-big" role="timer"></div>
    <div class="card-row">${TIMER_MINUTES.map(m => `<button class="scratchpad-mini-btn" data-minutes="${m}" title="${m} minutes">${m}</button>`).join('')}</div>
    <div class="card-row"><button class="btn-purple"></button><button class="btn-outline">Reset</button></div>`;
  const big = body.querySelector('.card-big');
  const main = body.querySelector('.btn-purple');
  const change = async (fields) => { await edit(fields); await syncAlarms(); };
  let card;

  const show = () => {
    const left = card.endsAt ? card.endsAt - Date.now() : card.left ?? card.minutes * 60_000;
    const seconds = Math.ceil(Math.max(0, left) / 1000);
    const done = card.endsAt && !seconds;
    big.textContent = done ? 'Time is up 🎉' : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    main.textContent = done ? 'Again' : card.endsAt ? 'Pause' : card.left ? 'Resume' : 'Start';
  };
  setInterval(() => { if (card.endsAt && body.isConnected) show(); }, 1000);

  main.addEventListener('click', () => change(c => c.endsAt > Date.now()
    ? { endsAt: null, left: c.endsAt - Date.now() }
    : { endsAt: Date.now() + (c.left ?? c.minutes * 60_000), left: null }));
  body.querySelector('.btn-outline').addEventListener('click', () => change(() => ({ endsAt: null, left: null })));
  body.querySelectorAll('[data-minutes]').forEach(b => b.addEventListener('click', () =>
    change(() => ({ minutes: Number(b.dataset.minutes), endsAt: null, left: null }))));

  return (latest) => {
    card = latest;
    body.querySelectorAll('[data-minutes]').forEach(b => b.classList.toggle('active', Number(b.dataset.minutes) === card.minutes));
    show();
  };
}

// ─────────────────────────────────────────────
// Countdown
// ─────────────────────────────────────────────
function _buildCountdown(body, edit) {
  body.innerHTML = '<div class="card-big"></div><input type="date" class="scratchpad-todo-input" aria-label="Date">';
  const [big, input] = body.children;
  input.addEventListener('change', () => edit(() => ({ date: input.value })));
  let date = '';
  const show = () => { big.textContent = _daysText(date); };
  setInterval(show, 60_000); // a page left open overnight
  return (card) => {
    date = card.date;
    if (input.value !== date && document.activeElement !== input) input.value = date;
    show();
  };
}

function _daysText(date) {
  if (!date) return 'Pick a date';
  const [y, m, d] = date.split('-').map(Number);
  const now = new Date();
  // Midnight to midnight; round, because a day with a clock change is 23 or 25 hours long
  const days = Math.round((new Date(y, m - 1, d) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86_400_000);
  if (!days) return 'Today 🎉';
  const count = `${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'}`;
  return days > 0 ? `${count} left` : `${count} ago`;
}
