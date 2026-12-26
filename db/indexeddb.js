// Board Tab — IndexedDB Layer
// Schema version: 1
// Stores: boards, pages, bookmarks, settings

const DB_NAME = 'BoardTabDB';
const DB_VERSION = 1;

let _db = null;

// Tells other open Board Tab pages (and hears from the popup) that boards, pages, bookmarks or cards changed
const _channel = new BroadcastChannel('boardtab');
const SHARED_SETTINGS = ['cards', 'reminders'];
const LOCAL_SETTINGS = ['link_opens', 'update', 'update_folder']; // of this computer only, not in a backup
function _announce(store, key) {
  if (store !== 'settings' || SHARED_SETTINGS.includes(key)) _channel.postMessage(store);
}
export function onExternalChange(fn) {
  _channel.onmessage = fn;
}

// ─────────────────────────────────────────────
// Init & Migration
// ─────────────────────────────────────────────
function _uuid(prefix = 'id') {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return prefix + '_' + crypto.randomUUID();
  }
  return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 9);
}

export function init() {
  if (_db) return Promise.resolve(_db);

  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (e) => {
      const db = e.target.result;

      // boards store
      if (!db.objectStoreNames.contains('boards')) {
        const bs = db.createObjectStore('boards', { keyPath: 'id' });
        bs.createIndex('order', 'order', { unique: false });
      }

      // pages store
      if (!db.objectStoreNames.contains('pages')) {
        const ps = db.createObjectStore('pages', { keyPath: 'id' });
        ps.createIndex('board_id', 'board_id', { unique: false });
        ps.createIndex('order', 'order', { unique: false });
      }

      // bookmarks store
      if (!db.objectStoreNames.contains('bookmarks')) {
        const bks = db.createObjectStore('bookmarks', { keyPath: 'id' });
        bks.createIndex('page_id', 'page_id', { unique: false });
        bks.createIndex('url', 'url', { unique: false });
        bks.createIndex('trashed_at', 'trashed_at', { unique: false });
        bks.createIndex('order', 'order', { unique: false });
      }

      // settings store (key-value)
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }
    };

    req.onsuccess = async (e) => {
      _db = e.target.result;
      await _migrateFromLocalStorage(_db);
      resolve(_db);
    };

    req.onerror = () => reject(req.error);
  });
}

async function _ensureDb() {
  if (!_db) {
    await init();
  }
  return _db;
}

// Migrate existing chrome.storage.local customBoards on first run
async function _migrateFromLocalStorage(db) {
  try {
    const migrated = await _idbRead(db, 'settings', 'migrated_v1');
    if (migrated && migrated.value) return;

    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      await _idbWrite(db, 'settings', { key: 'migrated_v1', value: true });
      return;
    }

    const stored = await new Promise(r =>
      chrome.storage.local.get(['customBoards', 'columnOrder', 'customBg'], res => r(res || {}))
    );

    const boards = stored.customBoards || [];
    const order = stored.columnOrder || [];
    const existingBg = stored.customBg || null;

    if (existingBg) {
      await _idbWrite(db, 'settings', { key: 'global_wallpaper', value: existingBg });
    }

    for (let i = 0; i < boards.length; i++) {
      const board = boards[i];
      const boardId = board.id || _uuid('board');
      const boardOrder = order.indexOf(boardId) !== -1 ? order.indexOf(boardId) : i + 100;

      await _idbWrite(db, 'boards', {
        id: boardId,
        title: board.title,
        icon: '',
        order: boardOrder,
        wallpaper_ref: null,
        accent_color: null,
        trashed_at: null
      });

      const pageId = _uuid('page');
      await _idbWrite(db, 'pages', {
        id: pageId,
        board_id: boardId,
        title: 'General',
        order: 0
      });

      for (let j = 0; j < (board.items || []).length; j++) {
        const item = board.items[j];
        await _idbWrite(db, 'bookmarks', {
          id: item.id || _uuid('bk'),
          page_id: pageId,
          url: item.url,
          title: item.title || item.url,
          favicon: '',
          description: '',
          tags: [],
          created_at: Date.now(),
          updated_at: Date.now(),
          order: j,
          trashed_at: null
        });
      }
    }

    if (order.length) {
      await _idbWrite(db, 'settings', { key: 'column_order', value: order });
    }

    await _idbWrite(db, 'settings', { key: 'migrated_v1', value: true });
  } catch (err) {
    console.warn('LocalStorage migration skipped:', err);
  }
}

// ─────────────────────────────────────────────
// Generic IDB helpers (safe auto-initialization)
// ─────────────────────────────────────────────
async function _idbWrite(db, store, data) {
  const activeDb = db || await _ensureDb();
  return new Promise((resolve, reject) => {
    const tx = activeDb.transaction(store, 'readwrite');
    const req = tx.objectStore(store).put(data);
    req.onsuccess = () => { _announce(store, data.key); resolve(req.result); };
    req.onerror = () => reject(req.error);
  });
}

// Write rows of one or more stores in one transaction: all of them or none
async function _idbWriteAll(rowsByStore) {
  const db = await _ensureDb();
  const stores = Object.keys(rowsByStore);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, 'readwrite');
    tx.oncomplete = () => { stores.forEach(_announce); resolve(); };
    tx.onabort = () => reject(tx.error);
    for (const store of stores) rowsByStore[store].forEach(row => tx.objectStore(store).put(row));
  });
}

async function _idbRead(db, store, key) {
  const activeDb = db || await _ensureDb();
  return new Promise((resolve, reject) => {
    const tx = activeDb.transaction(store, 'readonly');
    const req = tx.objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function _idbDelete(db, store, key) {
  const activeDb = db || await _ensureDb();
  return new Promise((resolve, reject) => {
    const tx = activeDb.transaction(store, 'readwrite');
    const req = tx.objectStore(store).delete(key);
    req.onsuccess = () => { _announce(store); resolve(); };
    req.onerror = () => reject(req.error);
  });
}

async function _idbGetAll(db, store) {
  const activeDb = db || await _ensureDb();
  return new Promise((resolve, reject) => {
    const tx = activeDb.transaction(store, 'readonly');
    const req = tx.objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function _idbGetByIndex(db, store, indexName, value) {
  const activeDb = db || await _ensureDb();
  return new Promise((resolve, reject) => {
    const tx = activeDb.transaction(store, 'readonly');
    const req = tx.objectStore(store).index(indexName).getAll(value);
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

// ─────────────────────────────────────────────
// Recovery — restored items whose page or board is gone still need a home
// ─────────────────────────────────────────────
async function _isLivePage(pageId) {
  const page = await DB.pages.get(pageId);
  return !!page && !page.trashed_at && _isLiveBoard(page.board_id);
}

async function _isLiveBoard(boardId) {
  const board = await DB.boards.get(boardId);
  return !!board && !board.trashed_at;
}

async function _recoveredBoardId() {
  const boards = await DB.boards.getAll();
  return (boards.find(b => b.title === 'Recovered') || await DB.boards.create('Recovered')).id;
}

async function _recoveredPageId() {
  const boardId = await _recoveredBoardId();
  const [page] = await DB.pages.getForBoard(boardId);
  return (page || await DB.pages.create(boardId, 'General')).id;
}

// ─────────────────────────────────────────────
// Backup — the fields the app cannot start without
// ─────────────────────────────────────────────
const BACKUP_FIELDS = {
  boards: ['id', 'title'],
  pages: ['id', 'board_id', 'title'],
  bookmarks: ['id', 'page_id', 'url', 'title'],
  settings: ['key']
};

function _isValidRow(row, fields) {
  return !!row && fields.every(f => typeof row[f] === 'string') &&
    typeof (row.description ?? '') === 'string' && Array.isArray(row.tags ?? []);
}

// ─────────────────────────────────────────────
// Public API namespace
// ─────────────────────────────────────────────
export const DB = {
  // Every row of every store, Trash included
  async dump() {
    const data = {};
    for (const store of Object.keys(BACKUP_FIELDS)) data[store] = await _idbGetAll(_db, store);
    data.settings = data.settings.filter(s => !LOCAL_SETTINGS.includes(s.key));
    return data;
  },

  // Merge a dump back by id, in one transaction: all of it or nothing
  async load(data) {
    const stores = Object.entries(BACKUP_FIELDS);
    if (!stores.every(([store, fields]) => Array.isArray(data[store]) && data[store].every(row => _isValidRow(row, fields)))) {
      throw new Error('This is not a complete Board Tab backup.');
    }
    data.settings = data.settings.filter(s => !LOCAL_SETTINGS.includes(s.key));
    const cards = data.settings.find(s => s.key === 'cards');
    if (cards) {
      if (!Array.isArray(cards.value)) throw new Error('This is not a complete Board Tab backup.');
      const inBackup = new Set(cards.value.map(c => c.id));
      cards.value.push(...((await DB.settings.get('cards')) || []).filter(c => !inBackup.has(c.id)));
    }
    return _idbWriteAll(Object.fromEntries(stores.map(([store]) => [store, data[store]])));
  },

  // ── Boards ──────────────────────────────────
  boards: {
    getAll: () => _idbGetAll(_db, 'boards').then(r => r.filter(b => !b.trashed_at).sort((a, b) => a.order - b.order)),
    getTrashed: () => _idbGetAll(_db, 'boards').then(r => r.filter(b => !!b.trashed_at)),
    get: (id) => _idbRead(_db, 'boards', id),
    save: (board) => _idbWrite(_db, 'boards', board),
    async softDelete(id) {
      const board = await DB.boards.get(id);
      if (board) {
        board.trashed_at = Date.now();
        await DB.boards.save(board);
      }
    },
    async restore(id) {
      const board = await DB.boards.get(id);
      if (board) {
        board.trashed_at = null;
        await DB.boards.save(board);
      }
    },
    hardDelete: (id) => _idbDelete(_db, 'boards', id),
    async create(title) {
      const all = await DB.boards.getAll();
      const board = {
        id: _uuid('board'),
        title,
        icon: '',
        order: (all.length ? Math.max(...all.map(b => b.order)) + 1 : 0),
        wallpaper_ref: null,
        accent_color: null,
        trashed_at: null
      };
      await _idbWrite(_db, 'boards', board);
      return board;
    },
    async reorder(ids) {
      for (let i = 0; i < ids.length; i++) {
        const board = await DB.boards.get(ids[i]);
        if (board) { board.order = i; await DB.boards.save(board); }
      }
    }
  },

  // ── Pages ────────────────────────────────────
  pages: {
    getAll: () => _idbGetAll(_db, 'pages'),
    getTrashed: () => _idbGetAll(_db, 'pages').then(r => r.filter(p => !!p.trashed_at)),
    getForBoard: (boardId) =>
      _idbGetByIndex(_db, 'pages', 'board_id', boardId).then(r =>
        r.filter(p => !p.trashed_at).sort((a, b) => a.order - b.order)
      ),
    get: (id) => _idbRead(_db, 'pages', id),
    save: (page) => _idbWrite(_db, 'pages', page),
    async softDelete(id) {
      const page = await DB.pages.get(id);
      if (page) { page.trashed_at = Date.now(); await DB.pages.save(page); }
    },
    async restore(id) {
      const page = await DB.pages.get(id);
      if (!page) return;
      page.trashed_at = null;
      if (!await _isLiveBoard(page.board_id)) page.board_id = await _recoveredBoardId();
      await DB.pages.save(page);
    },
    delete: async (id) => {
      // cascade delete bookmarks on this page
      const bks = await DB.bookmarks.getForPage(id);
      for (const bk of bks) await _idbDelete(_db, 'bookmarks', bk.id);
      await _idbDelete(_db, 'pages', id);
    },
    async create(boardId, title) {
      const existing = await DB.pages.getForBoard(boardId);
      const page = {
        id: _uuid('page'),
        board_id: boardId,
        title,
        order: existing.length ? Math.max(...existing.map(p => p.order)) + 1 : 0
      };
      await _idbWrite(_db, 'pages', page);
      return page;
    },
    async reorder(boardId, ids) {
      for (let i = 0; i < ids.length; i++) {
        const page = await DB.pages.get(ids[i]);
        if (page) { page.order = i; await DB.pages.save(page); }
      }
    }
  },

  // ── Bookmarks ────────────────────────────────
  bookmarks: {
    getForPage: (pageId) =>
      _idbGetByIndex(_db, 'bookmarks', 'page_id', pageId).then(r =>
        r.filter(b => !b.trashed_at).sort((a, b) => a.order - b.order)
      ),
    getAll: () => _idbGetAll(_db, 'bookmarks'),
    // Bookmarks a person can see: not trashed, on a live page of a live board
    async getAllActive() {
      const [bookmarks, pages, boards] = await Promise.all([DB.bookmarks.getAll(), DB.pages.getAll(), DB.boards.getAll()]);
      const boardIds = new Set(boards.map(b => b.id));
      const pageIds = new Set(pages.filter(p => !p.trashed_at && boardIds.has(p.board_id)).map(p => p.id));
      return bookmarks.filter(b => !b.trashed_at && pageIds.has(b.page_id));
    },
    getTrashed: () => _idbGetAll(_db, 'bookmarks').then(r => r.filter(b => !!b.trashed_at)),
    get: (id) => _idbRead(_db, 'bookmarks', id),
    save: (bk) => _idbWrite(_db, 'bookmarks', bk),
    create: (pageId, item) => DB.bookmarks.createMany(pageId, [item]).then(([bk]) => bk),
    async createMany(pageId, items) {
      const existing = await DB.bookmarks.getForPage(pageId);
      const start = Math.max(-1, ...existing.map(b => b.order)) + 1;
      const rows = items.map(({ url, title, favicon = '', description = '', tags = [] }, i) => ({
        id: _uuid('bk'),
        page_id: pageId,
        url,
        title: title || url,
        favicon,
        description,
        tags,
        created_at: Date.now(),
        updated_at: Date.now(),
        order: start + i,
        trashed_at: null
      }));
      await _idbWriteAll({ bookmarks: rows });
      return rows;
    },
    // Apply change(bookmark, index) to several bookmarks in one transaction
    async updateMany(ids, change) {
      const rows = (await Promise.all(ids.map(id => DB.bookmarks.get(id)))).filter(Boolean);
      rows.forEach((bk, i) => { change(bk, i); bk.updated_at = Date.now(); });
      await _idbWriteAll({ bookmarks: rows });
    },
    async moveMany(ids, pageId) {
      const existing = await DB.bookmarks.getForPage(pageId);
      const start = Math.max(-1, ...existing.map(b => b.order)) + 1;
      await DB.bookmarks.updateMany(ids, (bk, i) => { bk.page_id = pageId; bk.order = start + i; });
    },
    async softDelete(id) {
      const bk = await DB.bookmarks.get(id);
      if (bk) { bk.trashed_at = Date.now(); await DB.bookmarks.save(bk); }
    },
    async restore(id) {
      const bk = await DB.bookmarks.get(id);
      if (!bk) return;
      bk.trashed_at = null;
      bk.updated_at = Date.now();
      if (!await _isLivePage(bk.page_id)) bk.page_id = await _recoveredPageId();
      await DB.bookmarks.save(bk);
    },
    // Older versions could restore a bookmark onto a page that no longer exists
    async rescueLost() {
      const pageIds = new Set((await DB.pages.getAll()).map(p => p.id));
      const lost = (await DB.bookmarks.getAll()).filter(b => !b.trashed_at && !pageIds.has(b.page_id));
      if (!lost.length) return;
      const pageId = await _recoveredPageId();
      for (const bk of lost) await DB.bookmarks.save({ ...bk, page_id: pageId });
    },
    hardDelete: (id) => _idbDelete(_db, 'bookmarks', id),
    async purgeExpired() {
      const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
      const trashed = await DB.bookmarks.getTrashed();
      for (const bk of trashed) {
        if (bk.trashed_at < thirtyDaysAgo) await _idbDelete(_db, 'bookmarks', bk.id);
      }
    },
    async findByUrl(url, pageId = null) {
      const all = await DB.bookmarks.getAll();
      return all.filter(b => b.url === url && !b.trashed_at && (!pageId || b.page_id === pageId));
    },
    async reorder(pageId, ids) {
      for (let i = 0; i < ids.length; i++) {
        const bk = await DB.bookmarks.get(ids[i]);
        if (bk) { bk.order = i; await DB.bookmarks.save(bk); }
      }
    }
  },

  // ── Settings ─────────────────────────────────
  settings: {
    get: (key) => _idbRead(_db, 'settings', key).then(r => r ? r.value : null),
    set: (key, value) => _idbWrite(_db, 'settings', { key, value }),
    // Read and write in one step, so two open pages do not overwrite each other. change(value or null) returns the new value.
    async update(key, change) {
      const db = await _ensureDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('settings', 'readwrite');
        const store = tx.objectStore('settings');
        const req = store.get(key);
        let value;
        req.onsuccess = () => {
          value = change(req.result?.value ?? null);
          store.put({ key, value });
        };
        tx.oncomplete = () => { _announce('settings', key); resolve(value); };
        tx.onabort = () => reject(tx.error);
      });
    },
    async getAll() {
      const rows = await _idbGetAll(_db, 'settings');
      return Object.fromEntries(rows.map(r => [r.key, r.value]));
    }
  }
};
