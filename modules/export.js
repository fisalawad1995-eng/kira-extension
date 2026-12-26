// Board Tab — Export Module
// JSON export/import for boards and pages with round-trip compatibility.

import { DB } from '../db/indexeddb.js';

const EXPORT_VERSION = 1;

// ─────────────────────────────────────────────
// Export
// ─────────────────────────────────────────────

/**
 * Export a complete board (all pages + bookmarks) as a JSON blob download.
 */
export async function exportBoard(boardId) {
  const board = await DB.boards.get(boardId);
  if (!board) throw new Error('Board not found: ' + boardId);

  const pages = await DB.pages.getForBoard(boardId);
  const pagesWithBookmarks = [];
  for (const page of pages) {
    const bookmarks = await DB.bookmarks.getForPage(page.id);
    pagesWithBookmarks.push({ ...page, bookmarks });
  }

  const payload = {
    _boardtab_export_version: EXPORT_VERSION,
    type: 'board',
    exported_at: new Date().toISOString(),
    board: { ...board },
    pages: pagesWithBookmarks
  };

  _downloadJson(payload, `BoardTab_${_slug(board.title)}_${_dateStamp()}.json`);
}

/**
 * Export a single page as a JSON blob download.
 */
export async function exportPage(pageId) {
  const page = await DB.pages.get(pageId);
  if (!page) throw new Error('Page not found: ' + pageId);

  const board = await DB.boards.get(page.board_id);
  const bookmarks = await DB.bookmarks.getForPage(pageId);

  const payload = {
    _boardtab_export_version: EXPORT_VERSION,
    type: 'page',
    exported_at: new Date().toISOString(),
    board_title: board?.title || '',
    page: { ...page },
    bookmarks
  };

  _downloadJson(payload, `BoardTab_${_slug(page.title)}_${_dateStamp()}.json`);
}

/**
 * Back up every board, page, bookmark and setting (Trash included) as one download.
 * Chrome's own bookmarks are not in the file. DB.load() reads it back.
 */
export async function exportAll() {
  _downloadJson({
    _boardtab_export_version: EXPORT_VERSION,
    type: 'backup',
    exported_at: new Date().toISOString(),
    ...await DB.dump()
  }, `BoardTab_backup_${_dateStamp()}.json`);
}

// ─────────────────────────────────────────────
// Import from JSON
// ─────────────────────────────────────────────

/**
 * Import a board or page from a Board Tab JSON file.
 * Returns a summary { boardId, pagesImported, bookmarksImported, duplicatesSkipped }
 */
export async function importFromJson(json) {
  let data;
  try {
    data = typeof json === 'string' ? JSON.parse(json) : json;
  } catch {
    throw new Error('Invalid JSON file format.');
  }

  // Case 1: Native Board Tab export file
  if (data._boardtab_export_version || data.type === 'board' || data.type === 'page' || data.board || data.page) {
    if (data.type === 'board' || data.board) {
      return _importBoard(data);
    } else if (data.type === 'page' || data.page) {
      return _importPage(data);
    }
  }

  // Case 2: Chrome / Firefox / Generic Bookmark JSON
  return _importGenericJson(data);
}

// Add bookmarks from a file to a new page, skipping repeated addresses.
// The file may be hand-made: one value of the wrong type would stop every board from rendering.
async function _addUnique(pageId, items) {
  const seen = new Set();
  const unique = items.filter(i => typeof i?.url === 'string' && !seen.has(i.url) && seen.add(i.url));
  await DB.bookmarks.createMany(pageId, unique.map(i => ({
    url: i.url,
    title: String(i.title || ''),
    favicon: String(i.favicon || ''),
    description: String(i.description || ''),
    tags: Array.isArray(i.tags) ? i.tags.map(String) : []
  })));
  return { imported: unique.length, skipped: items.length - unique.length };
}

async function _importGenericJson(data) {
  const items = [];
  function extract(node, folderName = 'Imported') {
    if (!node) return;
    if (Array.isArray(node)) {
      node.forEach(n => extract(n, folderName));
      return;
    }
    if (typeof node === 'object') {
      if (node.url) {
        items.push({
          title: node.title || node.name || node.url,
          url: node.url,
          folder: node.folder || node.category || folderName
        });
      }
      const children = node.children || node.bookmarks || node.items;
      if (Array.isArray(children)) {
        extract(children, node.title || node.name || folderName);
      }
    }
  }

  extract(data);

  if (!items.length) {
    throw new Error('No valid bookmark URLs found in JSON file.');
  }

  const newBoard = await DB.boards.create('Imported Bookmarks');
  const byFolder = new Map();
  for (const item of items) {
    const folder = item.folder || 'General';
    if (!byFolder.has(folder)) byFolder.set(folder, []);
    byFolder.get(folder).push(item);
  }

  let bookmarksImported = 0;
  let duplicatesSkipped = 0;
  for (const [folder, folderItems] of byFolder) {
    const page = await DB.pages.create(newBoard.id, folder);
    const { imported, skipped } = await _addUnique(page.id, folderItems);
    bookmarksImported += imported;
    duplicatesSkipped += skipped;
  }

  return { boardId: newBoard.id, pagesImported: byFolder.size, bookmarksImported, duplicatesSkipped };
}

async function _importBoard(data) {
  // Create new board (new IDs to avoid conflicts)
  const newBoard = await DB.boards.create(data.board.title + ' (imported)');
  newBoard.icon = data.board.icon || '';
  newBoard.accent_color = data.board.accent_color || null;
  await DB.boards.save(newBoard);

  let pagesImported = 0;
  let bookmarksImported = 0;
  let duplicatesSkipped = 0;

  for (const pageData of (data.pages || [])) {
    const newPage = await DB.pages.create(newBoard.id, pageData.title);

    const { imported, skipped } = await _addUnique(newPage.id, pageData.bookmarks || []);
    bookmarksImported += imported;
    duplicatesSkipped += skipped;
    pagesImported++;
  }

  return { boardId: newBoard.id, pagesImported, bookmarksImported, duplicatesSkipped };
}

async function _importPage(data) {
  // Append to an existing board or create a new one? We create new board for simplicity.
  const newBoard = await DB.boards.create(data.board_title ? data.board_title + ' (imported)' : 'Imported');
  const newPage  = await DB.pages.create(newBoard.id, data.page.title);

  const { imported, skipped } = await _addUnique(newPage.id, data.bookmarks || []);
  return { boardId: newBoard.id, pagesImported: 1, bookmarksImported: imported, duplicatesSkipped: skipped };
}

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────
function _downloadJson(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function _slug(str) {
  return (str || 'export').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function _dateStamp() {
  return new Date().toISOString().slice(0, 10);
}
