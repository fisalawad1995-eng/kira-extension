// Board Tab — Tools (Ctrl+K)
// Duplicate links, dead links, sorting (by name, date or AI). They work on custom boards; Chrome folder boards are left alone.

import { DB } from '../db/indexeddb.js';
import { openReview } from './review.js';
import { aiState, suggestBoards, AI_UNAVAILABLE, AI_DOWNLOAD } from './ai.js';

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

const _trashStep = (title) => ({
  applyLabel: 'Move Ticked Links to Trash',
  onApply: async (ticked) => {
    await DB.bookmarks.updateMany(ticked.map(i => i.id), bk => { bk.trashed_at = Date.now(); });
    _refresh();
    return { title, hint: `Done. ${ticked.length} moved to Trash. You can restore them from there.` };
  }
});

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
  openReview({ title, items, hint: 'Ticked copies go to Trash. The one with a note or tags is kept, or else the oldest.', ..._trashStep(title) });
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
        return { title, items, hint: 'Open a link to be sure before you tick it: private or work pages can look dead from here.', ..._trashStep(title) };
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
  if (!confirm(`Sort every page of "${boardTitle}" by ${by}? The order you have now is lost.`)) return;
  for (const page of await DB.pages.getForBoard(boardId)) {
    const sorted = (await DB.bookmarks.getForPage(page.id)).sort(SORTS[by]);
    await DB.bookmarks.updateMany(sorted.map(b => b.id), (bk, i) => { bk.order = i; });
  }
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
          before: { page_id: bk.page_id, order: bk.order },
          detail: `Move to ${target.title} › ${target.page.title} · ${bk.url}`
        }));
      if (!items.length) return { title, hint: 'The AI found no better board for these links.' };
      return { title, items, hint: 'The AI can be wrong. Untick anything that should stay.', applyLabel: 'Move Ticked Links', onApply: (ticked) => _moveLinks(title, ticked) };
    }
  });
}

async function _moveLinks(title, items) {
  for (const pageId of new Set(items.map(i => i.toPage))) {
    await DB.bookmarks.moveMany(items.filter(i => i.toPage === pageId).map(i => i.id), pageId);
  }
  _refresh();
  return {
    title,
    hint: `Done. ${items.length} moved.`,
    closeLabel: 'Close',
    applyLabel: 'Undo',
    onApply: async () => {
      const before = new Map(items.map(i => [i.id, i.before]));
      await DB.bookmarks.updateMany([...before.keys()], bk => Object.assign(bk, before.get(bk.id)));
      _refresh();
    }
  };
}
