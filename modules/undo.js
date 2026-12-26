// Board Tab — Undo
// Actions happen at once and say so in a small message. The last ones of this page can be taken back, newest first.

import { DB } from '../db/indexeddb.js';

const KEEP = 20;
const SHOW_MS = 8000;
const LINK_FIELDS = ['page_id', 'order', 'tags', 'trashed_at', 'kept_at'];
const _actions = []; // { text, undo }
let _hideTimer = null;
let _working = Promise.resolve();

const _toast = document.createElement('div');
_toast.id = 'toast';
_toast.className = 'toast hidden';
_toast.setAttribute('role', 'status');
_toast.append(document.createElement('span'), document.createElement('button'));
_toast.lastChild.textContent = 'Undo';
_toast.lastChild.addEventListener('click', undoLast);
document.body.append(_toast);

export function say(text, canUndo = false) {
  _toast.firstChild.textContent = text;
  _toast.lastChild.classList.toggle('hidden', !canUndo);
  _toast.classList.remove('hidden');
  clearTimeout(_hideTimer);
  _hideTimer = setTimeout(() => _toast.classList.add('hidden'), SHOW_MS);
}

/** Say what just happened, and keep the way back. */
export function offerUndo(text, undo) {
  _actions.push({ text, undo });
  if (_actions.length > KEEP) _actions.shift();
  say(text, true);
}

export function undoLast() {
  const action = _actions.pop();
  if (!action) return;
  _working = _working.then(async () => {
    try {
      await action.undo();
      say(`Undone: ${action.text}`);
    } catch (err) {
      say(`Could not undo: ${err.message}`);
    }
    window.dispatchEvent(new CustomEvent('boardtab:refresh'));
  });
}

/** Run change() on these links and offer Undo. Only what it changed goes back, so a later rename or note stays. */
export async function trackLinks(text, ids, change) {
  const read = async () => new Map((await Promise.all(ids.map(id => DB.bookmarks.get(id)))).filter(Boolean).map(bk => [bk.id, bk]));
  const before = await read();
  await change();
  const after = await read();
  const old = new Map();
  for (const [id, bk] of before) {
    const now = after.get(id) || {};
    const fields = LINK_FIELDS.filter(f => JSON.stringify(bk[f]) !== JSON.stringify(now[f]));
    if (fields.length) old.set(id, Object.fromEntries(fields.map(f => [f, bk[f]])));
  }
  if (old.size) offerUndo(text, () => DB.bookmarks.updateMany([...old.keys()], bk => Object.assign(bk, old.get(bk.id))));
  else say(text);
}

document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
  // By letter, or by key position when the keyboard is set to a script without a Z
  if (e.key.toLowerCase() !== 'z' && !(e.code === 'KeyZ' && !/[a-z]/i.test(e.key))) return;
  if (e.target.closest?.('textarea, select, [contenteditable], input:not([type="checkbox"], [type="radio"])')) return;
  e.preventDefault();
  undoLast();
});
