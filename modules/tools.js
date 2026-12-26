// Board Tab — Tools (Ctrl+K)
// Duplicate links, dead links, sorting (by name, date or AI), asking in your own words, tags by AI. They work on custom boards; Chrome folder boards are left alone.

import { DB } from '../db/indexeddb.js';
import { openReview } from './review.js';
import { trackLinks } from './undo.js';
import { indexedLinks } from './search.js';
import { openLinks } from './boards.js';
import { aiState, suggestBoards, readRequest, pickLinks, suggestTags, AI_UNAVAILABLE, AI_DOWNLOAD } from './ai.js';

const ALL_SITES = { origins: ['*://*/*'] };
const CHECKS_AT_ONCE = 8;
const CHECK_TIMEOUT_MS = 10_000;

const _refresh = () => window.dispatchEvent(new CustomEvent('boardtab:refresh'));

/** Every link on a custom board, oldest first, with where it is ("Board › Page"). */
async function _getLinks() {
  const [bookmarks, pages, boards] = await Promise.all([DB.bookmarks.getAllActive(), DB.pages.getAll(), DB.boards.getAll()]);
  const boardTitles = new Map(boards.map(b => [b.id, b.title]));
  const places = new Map(pages.map(p => [p.id, `${boardTitles.get(p.board_id)} › ${p.title}`]));
  return bookmarks
    .sort((a, b) => a.created_at - b.created_at || a.order - b.order)
    .map(bk => ({ bk, id: bk.id, url: bk.url, title: bk.title || bk.url, place: places.get(bk.page_id) }));
}

const _count = (list) => `${list.length} link${list.length === 1 ? '' : 's'}`;

const TRASH_STEP = {
  applyLabel: 'Move Ticked Links to Trash',
  onApply: async (ticked) => {
    const ids = ticked.map(i => i.id);
    await trackLinks(`${_count(ids)} moved to Trash`, ids, () => DB.bookmarks.updateMany(ids, bk => { bk.trashed_at = Date.now(); }));
    _refresh();
  }
};

export async function findDuplicates() {
  const title = 'Duplicate Links';
  const groups = new Map();
  for (const link of await _getLinks()) {
    const key = link.url.replace(/\/$/, '');
    groups.set(key, [...(groups.get(key) || []), link]);
  }

  const items = [...groups.values()].filter(g => g.length > 1).flatMap(group => {
    const keep = group.find(l => l.bk.description || l.bk.tags?.length) || group[0];
    return group.map(link => ({
      ...link,
      checked: link !== keep,
      detail: `${link === keep ? 'Keep' : 'Copy'} · ${link.place} · ${link.url}`
    }));
  });

  if (!items.length) return openReview({ title, hint: 'No duplicates found on your boards.' });
  openReview({ title, items, hint: 'Ticked copies go to Trash. The one with a note or tags is kept, or else the oldest.', ...TRASH_STEP });
}

export async function findDeadLinks() {
  const title = 'Dead Links';
  const links = (await _getLinks()).filter(l => /^https?:/i.test(l.url));
  if (!links.length) return openReview({ title, hint: 'There are no web links on your boards yet.' });

  openReview({
    title,
    hint: `Board Tab will visit each of your ${links.length} links once, without your sign-ins, to see if the page is still there. Chrome will ask you to allow this, and the permission is given back at the end.`,
    applyLabel: 'Check My Links',
    onApply: async (_, { signal, progress }) => {
      if (!await chrome.permissions.request(ALL_SITES)) {
        return { title, hint: 'Nothing was checked, because the permission was not given.' };
      }
      try {
        const problems = await _checkAll(links, signal, progress);
        if (problems.every(p => p === 'Could not reach')) {
          return { title, hint: 'None of your links answered. Check your internet connection and try again.' };
        }
        const items = links.map((l, i) => ({ ...l, detail: `${problems[i]} · ${l.place} · ${l.url}`, problem: problems[i] })).filter(l => l.problem);
        if (!items.length) return { title, hint: `All ${links.length} links work.` };
        return { title, items, hint: 'Open a link to be sure before you tick it: private or work pages can look dead from here.', ...TRASH_STEP };
      } finally {
        await chrome.permissions.remove(ALL_SITES);
      }
    }
  });
}

/** One entry per link: '' when it works, else what is wrong. */
async function _checkAll(links, signal, progress) {
  const problems = [];
  let next = 0, done = 0;
  const worker = async () => {
    while (next < links.length && !signal.aborted) {
      const i = next++;
      problems[i] = await _checkLink(links[i].url, signal);
      progress(`Checked ${++done} of ${links.length}…`);
    }
  };
  await Promise.all(Array.from({ length: CHECKS_AT_ONCE }, worker));
  return problems;
}

async function _checkLink(url, signal) {
  try {
    const res = await fetch(url, {
      credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([signal, AbortSignal.timeout(CHECK_TIMEOUT_MS)])
    });
    res.body?.cancel(); // the status is enough, do not download the page
    return res.status === 404 || res.status === 410 ? 'Page not found' : '';
  } catch {
    return 'Could not reach';
  }
}

const SORTS = {
  name: (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }),
  newest: (a, b) => b.created_at - a.created_at
};

export async function sortBoard(boardId, boardTitle, by) {
  const pages = await DB.pages.getForBoard(boardId);
  const sorted = (await Promise.all(pages.map(p => DB.bookmarks.getForPage(p.id)))).flatMap(links => links.sort(SORTS[by])).map(b => b.id);
  await trackLinks(`"${boardTitle}" sorted by ${by}`, sorted, () => DB.bookmarks.updateMany(sorted, (bk, i) => { bk.order = i; }));
  _refresh();
}

export async function sortWithAi(boardId, boardTitle) {
  const title = `Sort "${boardTitle}" with AI`;
  const state = await aiState();
  if (state === 'unavailable') return openReview({ title, hint: AI_UNAVAILABLE });

  let links = [];
  const targets = [];
  for (const board of await DB.boards.getAll()) {
    const pages = await DB.pages.getForBoard(board.id);
    const bookmarks = (await Promise.all(pages.map(p => DB.bookmarks.getForPage(p.id)))).flat();
    if (board.id === boardId) links = bookmarks.filter(b => URL.canParse(b.url));
    else if (pages.length) targets.push({ title: board.title, page: pages[0], examples: bookmarks.slice(0, 5).map(b => b.title) });
  }
  if (!links.length) return openReview({ title, hint: 'There are no links on this board.' });
  if (!targets.length) return openReview({ title, hint: 'Make at least one more board first, so there is somewhere to move links to.' });

  openReview({
    title,
    hint: `Chrome's own AI will read the ${links.length} link titles on this computer and suggest a better board for each. Nothing is sent out, and nothing moves until you agree.${state === 'available' ? '' : ` ${AI_DOWNLOAD}`}`,
    applyLabel: 'Suggest Boards',
    onApply: async (_, run) => {
      const picks = await suggestBoards(links, targets, run);
      const items = links
        .map((bk, i) => ({ bk, target: targets[picks[i]] }))
        .filter(({ target }) => target)
        .map(({ bk, target }) => ({
          id: bk.id, url: bk.url, title: bk.title, checked: true, toPage: target.page.id,
          detail: `Move to ${target.title} › ${target.page.title} · ${bk.url}`
        }));
      if (!items.length) return { title, hint: 'The AI found no better board for these links.' };
      return { title, items, hint: 'The AI can be wrong. Untick anything that should stay.', applyLabel: 'Move Ticked Links', onApply: _moveLinks };
    }
  });
}

/** Find or move links, asked in someone's own words. */
export async function askBoardTab(question) {
  const title = `“${question}”`;
  const state = await aiState();
  if (state === 'unavailable') return openReview({ title, hint: AI_UNAVAILABLE });
  openReview({
    title,
    hint: state === 'available' ? 'Reading your request…' : `Chrome's own AI reads your links on this computer. ${AI_DOWNLOAD}`,
    applyLabel: 'Ask',
    runNow: state === 'available',
    onApply: (_, run) => _answer(title, question, run)
  });
}

async function _answer(title, question, run) {
  const boards = await DB.boards.getAll();
  const { action, board } = await readRequest(question, boards.map(b => b.title), run);

  if (action === 'find') {
    const links = indexedLinks().filter(l => URL.canParse(l.url)); // Chrome folders too
    const found = links.length ? await pickLinks(question, links, run) : [];
    if (!found.length) return { title, hint: 'Nothing found. Try other words, or the normal search.' };
    return {
      title,
      hint: `Found ${_count(found)}. The AI can miss some.`,
      items: found.map(l => ({ url: l.url, title: l.title || l.url, detail: `${l.board_title} › ${l.page_title} · ${l.url}`, checked: found.length === 1 })),
      applyLabel: 'Open Ticked Links',
      onApply: (ticked) => openLinks(ticked.map(l => l.url))
    };
  }

  if (action === 'move') {
    const [page] = board === -1 ? [] : await DB.pages.getForBoard(boards[board].id);
    if (!page) return { title, hint: 'I am not sure which board you mean. Ask again with the name of the board, like “move video links to Play”.' };
    const there = new Set((await DB.pages.getForBoard(boards[board].id)).map(p => p.id));
    const links = (await _getLinks()).filter(l => !there.has(l.bk.page_id) && URL.canParse(l.url));
    const found = links.length ? await pickLinks(question, links, run) : [];
    if (!found.length) return { title, hint: `Nothing found to move to “${boards[board].title}”.` };
    return {
      title,
      hint: `These links would move to “${boards[board].title} › ${page.title}”. Untick anything that should stay.`,
      items: found.map(l => ({ id: l.id, url: l.url, title: l.title, checked: true, toPage: page.id, detail: `${l.place} · ${l.url}` })),
      applyLabel: 'Move Ticked Links',
      onApply: _moveLinks
    };
  }

  return { title, hint: 'I can find links and move links. Try “find the bread recipe” or “move video links to Play”.' };
}

export async function suggestBoardTags(boardId, boardTitle) {
  const title = `Suggest Tags for "${boardTitle}"`;
  const state = await aiState();
  if (state === 'unavailable') return openReview({ title, hint: AI_UNAVAILABLE });

  const pages = await DB.pages.getForBoard(boardId);
  const links = (await Promise.all(pages.map(p => DB.bookmarks.getForPage(p.id)))).flat().filter(bk => !bk.tags?.length && URL.canParse(bk.url));
  if (!links.length) return openReview({ title, hint: 'Every link on this board already has a tag.' });

  openReview({
    title,
    hint: `Chrome's own AI will read the ${links.length} link titles without a tag, on this computer. Nothing is saved until you agree.${state === 'available' ? '' : ` ${AI_DOWNLOAD}`}`,
    applyLabel: 'Suggest Tags',
    onApply: async (_, run) => {
      const uses = new Map();
      for (const { tags = [] } of await DB.bookmarks.getAllActive()) for (const tag of tags) uses.set(tag, (uses.get(tag) || 0) + 1);
      const inUse = [...uses].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([tag]) => tag);
      const suggested = await suggestTags(links, inUse, run);
      const items = links
        .map((bk, i) => ({ id: bk.id, url: bk.url, title: bk.title || bk.url, checked: true, tags: suggested[i], detail: suggested[i].map(t => `#${t}`).join(' ') }))
        .filter(i => i.tags.length);
      if (!items.length) return { title, hint: 'The AI found no good tags for these links.' };
      return { title, items, hint: 'The AI can be wrong. Untick what you do not want.', applyLabel: 'Add Ticked Tags', onApply: _addTags };
    }
  });
}

async function _addTags(items) {
  const ids = items.map(i => i.id);
  await trackLinks(`${_count(items)} tagged`, ids, () => DB.bookmarks.updateMany(ids, (bk) => { bk.tags = items.find(i => i.id === bk.id).tags; }));
  _refresh();
}

async function _moveLinks(items) {
  await trackLinks(`${_count(items)} moved`, items.map(i => i.id), async () => {
    for (const pageId of new Set(items.map(i => i.toPage))) {
      await DB.bookmarks.moveMany(items.filter(i => i.toPage === pageId).map(i => i.id), pageId);
    }
  });
  _refresh();
}
