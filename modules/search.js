// Board Tab — Smart Search Module
// Builds an in-memory index; zero IndexedDB reads per keystroke.

import { DB } from '../db/indexeddb.js';

let _searchIndex = []; // flat array of indexable entries

/** "#Work, later" → ["work", "later"] */
export function parseTags(raw) {
  return [...new Set(
    (raw || '')
      .split(/[\s,]+/)
      .map(t => t.replace(/^#+/, '').trim().toLowerCase())
      .filter(Boolean)
  )].slice(0, 12);
}

// ─────────────────────────────────────────────
// Build / refresh index
// ─────────────────────────────────────────────

function buildSearchIndex(items) {
  _searchIndex = (items || []).map(bk => ({
    id: bk.id,
    page_id: bk.page_id,
    board_id: bk.board_id || '',
    title_lower: (bk.title || '').toLowerCase(),
    url_lower: (bk.url || '').toLowerCase(),
    tags_lower: (bk.tags || []).join(' ').toLowerCase(),
    note_lower: (bk.description || '').toLowerCase(),
    page_title_lower: (bk.page_title || '').toLowerCase(),
    board_title_lower: (bk.board_title || '').toLowerCase(),
    // original refs for display
    title: bk.title,
    url: bk.url,
    favicon: bk.favicon || '',
    page_title: bk.page_title || 'Page',
    board_title: bk.board_title || 'Board',
    tags: bk.tags || []
  }));
}

/** Read every board and Chrome folder again. Call after any change that could affect search results. */
export async function refreshSearchIndex() {
  const customBookmarks = await DB.bookmarks.getAllActive();
  const nativeFolders = await getNativeFolders();
  const { pageMap, boardMap } = await _buildMaps();

  const formattedCustom = customBookmarks.map(bk => ({
    id: bk.id,
    page_id: bk.page_id,
    board_id: pageMap[bk.page_id]?.board_id ?? '',
    title: bk.title,
    url: bk.url,
    favicon: bk.favicon || '',
    board_title: boardMap[pageMap[bk.page_id]?.board_id]?.title || 'Board',
    page_title: pageMap[bk.page_id]?.title || 'Page',
    tags: bk.tags || [],
    description: bk.description || ''
  }));

  const formattedNative = [];
  function recurseNative(folders, parentTitle) {
    for (const folder of folders) {
      const folderTitle = folder.title || parentTitle || 'Bookmarks';
      (folder.children || []).forEach(child => {
        if (child.url) {
          formattedNative.push({
            id: child.id,
            page_id: folder.id,
            board_id: folder.id,
            title: child.title || child.url,
            url: child.url,
            favicon: '',
            board_title: folderTitle,
            page_title: 'Folder',
            tags: []
          });
        } else if (child.children) {
          recurseNative([child], folderTitle);
        }
      });
    }
  }
  recurseNative(nativeFolders, '');

  buildSearchIndex([...formattedCustom, ...formattedNative]);
}

async function _buildMaps() {
  const boards = await DB.boards.getAll();
  const boardMap = {};
  boards.forEach(b => { boardMap[b.id] = { title: b.title }; });

  const pageMap = {};
  for (const board of boards) {
    const pages = await DB.pages.getForBoard(board.id);
    pages.forEach(p => { pageMap[p.id] = { title: p.title, board_id: board.id }; });
  }
  return { pageMap, boardMap };
}

/** The Chrome bookmark folders shown as boards. */
export async function getNativeFolders() {
  const [hiddenFolders, showEmpty] = await Promise.all([
    DB.settings.get('hidden_folders').then(res => res || []),
    DB.settings.get('show_empty_folders').then(res => res || false)
  ]);

  return new Promise(resolve => {
    chrome.bookmarks.getTree(tree => {
      if (!tree || !tree[0]) { resolve([]); return; }
      const rootFolders = tree[0].children || [];
      const filtered = rootFolders.filter(f => {
        if (!f.children) return false;
        if (hiddenFolders.includes(f.id)) return false;
        const hasBookmarks = f.children.some(c => c.url);
        if (!hasBookmarks && !showEmpty) return false;
        return true;
      });
      resolve(filtered);
    });
  });
}

/** Every link that can be found, as { id, title, url, board_title, page_title, … }. */
export const indexedLinks = () => _searchIndex;

/**
 * Search the in-memory index. Pure function — no async.
 * @param {string} query
 * @param {{ scope: 'all'|'board', boardId?: string, exact: boolean }} opts
 * @returns {Array} ranked results sorted by score descending
 */
export function search(query, opts = {}) {
  if (!query || !query.trim()) return [];

  const q = query.trim().toLowerCase().replace(/(^|\s)#+(?=\S)/g, '$1');
  if (!q) return [];
  const { scope = 'all', boardId = null, exact = false } = opts;

  const entries = scope === 'board' && boardId
    ? _searchIndex.filter(e => e.board_id === boardId)
    : _searchIndex;

  const results = [];

  for (const entry of entries) {
    const score = _scoreEntry(entry, q, exact);
    if (score > 0) results.push({ ...entry, _score: score });
  }

  results.sort((a, b) => b._score - a._score);
  return results;
}

function _scoreEntry(entry, q, exact) {
  let score = 0;

  if (exact) {
    // literal substring match, case-insensitive
    if (entry.title_lower.includes(q)) score += 3;
    if (entry.tags_lower.includes(q)) score += 2;
    if (entry.url_lower.includes(q)) score += 1;
    if (entry.note_lower.includes(q)) score += 1;
  } else {
    // token-overlap fuzzy: every query token must appear somewhere
    const tokens = q.split(/\s+/).filter(Boolean);

    const titleMatches = tokens.filter(t => entry.title_lower.includes(t)).length;
    const tagMatches = tokens.filter(t => entry.tags_lower.includes(t)).length;
    const urlMatches = tokens.filter(t => entry.url_lower.includes(t)).length;

    if (titleMatches === tokens.length) score += 3 * titleMatches;
    else if (titleMatches > 0) score += titleMatches;

    if (tagMatches === tokens.length) score += 2 * tagMatches;
    else if (tagMatches > 0) score += tagMatches;

    if (urlMatches === tokens.length) score += urlMatches;
    if (tokens.every(t => entry.note_lower.includes(t))) score += tokens.length;
  }

  return score;
}

/**
 * Returns current index size (useful for dev/debug)
 */
export function indexSize() {
  return _searchIndex.length;
}
