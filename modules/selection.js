// Board Tab — Selection Module
// Pick several links on custom boards, then open, move, tag or delete them together.

import { DB } from '../db/indexeddb.js';
import { parseTags } from './search.js';
import { openLinks } from './boards.js';
import { askText } from './review.js';
import { trackLinks } from './undo.js';

const _selected = new Map(); // bookmark id → url
let _anchor = null;          // last row toggled, start of a Shift+click range

/**
 * @param {{ onChanged: () => void }} handlers
 */
export function initSelection({ onChanged }) {
  const act = async (done, fn) => {
    const ids = [..._selected.keys()];
    await trackLinks(`${_countText()} ${done}`, ids, () => fn(ids));
    clearSelection();
    onChanged();
  };
  const on = (name, fn) => document.querySelector(`#selection-bar [data-act="${name}"]`).addEventListener('click', fn);

  on('cancel', clearSelection);
  on('delete', () => act('moved to Trash', ids => DB.bookmarks.updateMany(ids, bk => { bk.trashed_at = Date.now(); })));
  on('open', () => {
    openLinks([..._selected.values()]);
    clearSelection();
  });
  on('tag', () => {
    askText({ title: `Add tags to ${_countText()}`, label: 'Tags', placeholder: '#work #docs  or  work, docs', onSave: (text) => {
      const tags = parseTags(text);
      act('tagged', ids => DB.bookmarks.updateMany(ids, bk => { bk.tags = [...new Set([...(bk.tags || []), ...tags])]; }));
    } });
  });
  document.getElementById('selection-move').addEventListener('change', (e) => {
    const pageId = e.target.value;
    if (pageId) act('moved', ids => DB.bookmarks.moveMany(ids, pageId));
  });
}

/** Give a bookmark row its checkbox. Once one row is selected, clicking any row toggles it. */
export function attachSelect(row, id) {
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.className = 'bookmark-select';
  box.title = 'Select (Shift+click for a range)';
  box.setAttribute('aria-label', 'Select this link');
  row.dataset.bookmarkId = id;
  row.prepend(box);
  _mark(row, _selected.has(id));

  row.addEventListener('click', (e) => {
    if (e.target !== box) {
      if (!_selected.size || e.target.closest('button, input')) return;
      e.preventDefault(); // toggle the row, do not open the link
    }
    const on = !_selected.has(id);
    const rows = [...row.parentElement.querySelectorAll('.bookmark-item')];
    const [from, to] = [rows.indexOf(e.shiftKey ? _anchor : row), rows.indexOf(row)].sort((a, b) => a - b);
    rows.slice(from === -1 ? to : from, to + 1).forEach(r => _toggle(r, on));
    _anchor = row;
    _renderBar();
  });
}

export function clearSelection() {
  _selected.clear();
  _anchor = null;
  document.querySelectorAll('.bookmark-item.selected').forEach(row => _mark(row, false));
  _renderBar();
}

/** After a re-render: forget links that are no longer on any board. */
export function pruneSelection() {
  if (!_selected.size) return;
  const shown = new Set([...document.querySelectorAll('.bookmark-item')].map(row => row.dataset.bookmarkId));
  for (const id of _selected.keys()) if (!shown.has(id)) _selected.delete(id);
  _renderBar();
}

function _toggle(row, on) {
  if (on) _selected.set(row.dataset.bookmarkId, row.querySelector('a').href);
  else _selected.delete(row.dataset.bookmarkId);
  _mark(row, on);
}

function _mark(row, on) {
  row.classList.toggle('selected', on);
  row.querySelector('.bookmark-select').checked = on;
}

function _countText() {
  return `${_selected.size} link${_selected.size === 1 ? '' : 's'}`;
}

function _renderBar() {
  const bar = document.getElementById('selection-bar');
  const wasHidden = bar.classList.contains('hidden');
  bar.classList.toggle('hidden', !_selected.size);
  document.body.classList.toggle('selecting', _selected.size > 0);
  document.getElementById('selection-count').textContent = `${_countText()} selected`;
  if (wasHidden && _selected.size) _fillMoveTargets();
}

async function _fillMoveTargets() {
  const select = document.getElementById('selection-move');
  const groups = [];
  for (const board of await DB.boards.getAll()) {
    const group = document.createElement('optgroup');
    group.label = board.title;
    for (const page of await DB.pages.getForBoard(board.id)) group.append(new Option(page.title, page.id));
    groups.push(group);
  }
  select.replaceChildren(new Option('Move to…', ''), ...groups);
}
