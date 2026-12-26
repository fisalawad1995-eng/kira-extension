// Board Tab — Side Panel
// Board Tab beside any page: save the page in front with one click, search, and open links.

import { init as initDB, DB, onExternalChange } from '../db/indexeddb.js';
import { search, refreshSearchIndex, getNativeFolders } from '../modules/search.js';
import { applyMode, applyAccent } from '../modules/theme.js';
import { createFaviconImg, pageOptions } from '../modules/boards.js';
import { takePicture, keepPicture } from '../modules/pictures.js';
import { offerUndo } from '../modules/undo.js';
import { watchOpens } from '../modules/reminders.js';

const MAX_RESULTS = 50;
const $ = (id) => document.getElementById(id);

let _tab = null;   // the page in front
let _boards = [];  // { id, title, parts: [{ title, links: [{ title, url }] }] }, in the order of the new tab page
let _drawCount = 0;

async function draw() {
  const thisDraw = ++_drawCount;
  const boards = (await getNativeFolders()).map(({ id, title, children }) =>
    ({ id, title, parts: [{ title: '', links: children.filter(c => c.url) }] }));
  for (const { id, title } of await DB.boards.getAll()) {
    const pages = await DB.pages.getForBoard(id);
    const parts = await Promise.all(pages.map(async page => ({ title: page.title, links: await DB.bookmarks.getForPage(page.id) })));
    boards.push({ id, title, parts });
  }
  const [options, last, mode, accent, blur] = await Promise.all([
    pageOptions(), ...['qs_last_target', 'theme_mode', 'theme_accent', 'blur_enabled'].map(DB.settings.get), refreshSearchIndex()]);
  if (thisDraw !== _drawCount) return; // a newer one is on its way

  _boards = boards;
  applyMode(mode || 'dark', false);
  if (accent) applyAccent(accent, false);
  $('panel-list').classList.toggle('blurred', !!blur);

  const target = $('target');
  const wanted = [target.value, last?.pageId];
  target.replaceChildren(...options.length ? options : [new Option('New board “My Links”', '')]);
  for (const option of target.querySelectorAll('optgroup option')) option.text = `${option.parentElement.label} › ${option.text}`; // the closed list shows no board
  target.value = wanted.find(id => id && [...target.options].some(o => o.value === id)) ?? target.options[0]?.value;
  drawThisPage();
  drawList();
}

function drawThisPage() {
  const canSave = /^(https?|file):/.test(_tab?.url);
  const place = canSave && _boards.flatMap(b => b.parts.filter(p => p.links.some(l => l.url === _tab.url)).map(p => _place(b, p)))[0];
  $('this-title').textContent = canSave ? _tab.title : 'Open a page to save it here';
  $('this-place').textContent = `✓ Saved in ${place}`;
  $('this-place').classList.toggle('hidden', !place);
  $('this-add').classList.toggle('hidden', !canSave || !!place);
}

const _place = (board, part) => part.title ? `${board.title} › ${part.title}` : board.title;

function drawList() {
  const list = $('panel-list');
  const query = $('panel-search').value.trim();
  const empty = document.createElement('div');
  empty.className = 'board-empty-state';

  if (query) {
    empty.textContent = 'Nothing found';
    const found = search(query).slice(0, MAX_RESULTS);
    list.replaceChildren(...found.length ? found.map(r => _link(r, `${r.board_title} › ${r.page_title}`)) : [empty]);
    return;
  }
  const open = new Set([...list.querySelectorAll('details[open]')].map(d => d.dataset.id));
  empty.textContent = 'No links yet';
  list.replaceChildren(..._boards.length ? _boards.map(board => {
    const details = document.createElement('details');
    details.dataset.id = board.id;
    details.open = open.has(board.id);
    const summary = document.createElement('summary');
    summary.textContent = board.title;
    details.append(summary);
    for (const part of board.parts) {
      if (board.parts.length > 1) {
        const name = document.createElement('div');
        name.className = 'panel-part';
        name.textContent = part.title;
        details.append(name);
      }
      details.append(...part.links.map(link => _link(link)));
    }
    return details;
  }) : [empty]);
}

function _link({ url, title }, detail) {
  const link = document.createElement('a');
  link.className = 'bookmark-link-content';
  link.href = url;
  link.target = '_blank'; // or the page would open inside the panel
  link.title = url;
  const text = document.createElement('div');
  text.className = 'bookmark-text';
  for (const [className, words] of [['bookmark-title', title || url], ['bookmark-meta', detail]]) {
    if (!words) continue;
    const line = document.createElement('span');
    line.className = className;
    line.textContent = words;
    text.append(line);
  }
  link.append(createFaviconImg(url), text);
  return link;
}

async function add() {
  const { id, url, title } = _tab;
  $('btn-add').disabled = true;
  try {
    // Only works on pages where the person opened the panel from the page's own menu or the Board Tab button
    const picture = (await DB.settings.get('qs_keep_picture') ?? true) && await takePicture(id);
    const pageId = $('target').value || (await DB.pages.create((await DB.boards.create('My Links')).id, 'General')).id;
    const link = await DB.bookmarks.create(pageId, { url, title });
    if (picture) await keepPicture(url, picture).catch(() => {}); // the link itself is saved, that matters more
    await DB.settings.set('qs_last_target', { boardId: (await DB.pages.get(pageId)).board_id, pageId });
    offerUndo('Page added', () => DB.bookmarks.hardDelete(link.id));
    await draw();
  } finally {
    $('btn-add').disabled = false;
  }
}

async function followTab() {
  [_tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  drawThisPage();
}

await initDB();
watchOpens();
await draw();
await followTab();
$('btn-add').addEventListener('click', add);
$('panel-search').addEventListener('input', drawList);
window.addEventListener('boardtab:refresh', draw);
onExternalChange(draw);
for (const event of ['onCreated', 'onRemoved', 'onChanged', 'onMoved']) chrome.bookmarks[event].addListener(draw);
chrome.tabs.onActivated.addListener(followTab);
chrome.tabs.onUpdated.addListener((id, change) => { if (id === _tab?.id && (change.url || change.title)) followTab(); });
