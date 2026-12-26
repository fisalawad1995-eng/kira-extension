// Board Tab — Guide
// A tour that points at the real buttons and moves on once the person has tried them. The page stays usable all the time.

import { DB } from '../db/indexeddb.js';

const VERSION = 3; // raise it to offer the tour again after a big update
const CHECK_MS = 200;
const PRAISE_MS = 1000;
const BUSY = '.context-menu, .modal:not(.hidden)';

// target: what to point at; a step is left out when that is not on the page.
// done: the step is finished when there are more of these than before.
const BASICS = [
  {
    title: 'Make a board', target: '#btn-add-board', done: '.board-column[data-board-id]',
    text: 'A board holds your links. Click + Board, type a name and press Enter.'
  },
  {
    title: 'Add a link', target: '.board-column[data-board-id] .board-header-btn[title="Add bookmark"]', done: '.bookmark-item',
    text: 'Click + on the board and paste an address. On any web page, Alt+Shift+S saves that page.'
  }
];
const TOUR = [
  {
    title: 'Right-click a link', target: '.bookmark-item', done: '.context-menu',
    text: 'The menu has notes, tags and Remind Me, which brings a link back at the right time.'
  },
  {
    title: 'See links as pictures', target: '.board-column:not(.live-card) .board-header-btn[title="More options"]', done: '.view-pictures',
    text: 'Click ⋯ on this board and choose Show as Pictures. You can switch back in the same place.'
  },
  {
    title: 'Add a live card', target: '#btn-add-card', done: '.live-card',
    text: 'Click + Card and pick one: a to-do list, a note, a timer or a countdown. Drag it where you want it.'
  },
  {
    title: 'Find anything', target: '#btn-spotlight-open', done: '#spotlight-modal:not(.hidden)',
    text: 'Press Ctrl+K and type. Start with > to see every tool, like sorting, duplicate links, AI and the side panel. Esc closes it.'
  },
  {
    title: "That's the tour", target: '#btn-guide',
    text: 'If something goes wrong, Ctrl+Z takes it back. Click ? to see this tour again.'
  }
];

const _ring = document.createElement('div');
_ring.className = 'guide-ring hidden';
const _box = document.createElement('div');
_box.id = 'guide';
_box.className = 'guide hidden';
_box.setAttribute('role', 'dialog');
_box.setAttribute('aria-labelledby', 'guide-title');
_box.innerHTML = `
  <h3 id="guide-title"></h3>
  <p id="guide-text" aria-live="polite"></p>
  <div class="guide-buttons">
    <span id="guide-count"></span>
    <button id="guide-close" class="btn-outline"></button>
    <button id="guide-next" class="btn-purple"></button>
  </div>`;
document.body.append(_ring, _box);
const _part = (name) => _box.querySelector(`#guide-${name}`);

let _timer = null;

/** Offer the tour once to a new person, and once after this update. */
export async function offerGuide() {
  const { guide_seen, has_seen_onboarding } = await DB.settings.getAll();
  if (guide_seen >= VERSION) return;
  _show(has_seen_onboarding ? [{
    title: 'Board Tab 3.0 is here',
    text: 'New: live cards, picture boards, reminders, a side panel and more. Want a short tour? You try each thing yourself.'
  }, ...TOUR] : [{
    title: 'Welcome to Board Tab',
    text: 'Want a short tour? You try each thing yourself.'
  }, ...BASICS, ...TOUR], 0);
  _part('next').focus();
}

export const startGuide = () => _show([...BASICS, ...TOUR], 0);

function _show(steps, i) {
  clearInterval(_timer);
  const step = steps[i];
  if (!step) return _close();
  const target = () => step.target ? [...document.querySelectorAll(step.target)].find(el => el.checkVisibility()) : null;
  const next = () => _show(steps, i + 1);
  if (step.target && !target()) return next();

  const isOffer = !step.target;
  _part('title').textContent = step.title;
  _part('text').textContent = step.text;
  _part('count').textContent = isOffer ? '' : `${i + (steps[0].target ? 1 : 0)} of ${steps.filter(s => s.target).length}`;
  _part('close').textContent = isOffer ? 'Not now' : 'End tour';
  _part('close').classList.toggle('hidden', i === steps.length - 1);
  _part('next').textContent = isOffer ? 'Start' : step.done ? 'Skip' : 'Done';
  _part('next').onclick = next;
  _box.classList.remove('hidden');
  target()?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  _place(target());

  const count = () => step.done ? document.querySelectorAll(step.done).length : 0;
  const before = count();
  let doneAt = 0;
  _timer = setInterval(() => {
    _place(target()); // boards move and are drawn again while the tour is open
    if (!doneAt && count() > before) {
      doneAt = Date.now();
      _part('title').textContent = `✓ ${step.title}`;
      _part('next').textContent = 'Next';
    }
    if (doneAt && Date.now() - doneAt > PRAISE_MS && !document.querySelector(BUSY)) next();
  }, CHECK_MS);
}

/** Ring around the target and the text next to it, or the text in the middle without one. */
function _place(el) {
  _ring.classList.toggle('hidden', !el);
  _box.classList.toggle('centered', !el);
  if (!el) { _box.style.left = _box.style.top = ''; return; }
  const { left, top, bottom, width, height } = el.getBoundingClientRect();
  Object.assign(_ring.style, { left: `${left - 6}px`, top: `${top - 6}px`, width: `${width + 12}px`, height: `${height + 12}px` });
  const below = bottom + 18;
  _box.style.left = `${Math.max(12, Math.min(left, innerWidth - _box.offsetWidth - 12))}px`;
  _box.style.top = `${below + _box.offsetHeight < innerHeight ? below : Math.max(12, top - _box.offsetHeight - 18)}px`;
}

function _close() {
  clearInterval(_timer);
  _box.classList.add('hidden');
  _ring.classList.add('hidden');
  DB.settings.set('guide_seen', VERSION);
}

_part('close').addEventListener('click', _close);
// Before the page's own Esc, so the first Esc closes an open window or menu and only the next one the tour
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !_box.classList.contains('hidden') && !document.querySelector(BUSY)) _close();
}, true);
