// Loads the real extension in Chromium, one throwaway profile per test.
// Run: node --test tests/extension.test.js   (needs Playwright)
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const EXT = path.resolve(__dirname, '..');

async function open(t, { ext = EXT } = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'boardtab-'));
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, viewport: { width: 1440, height: 850 }, acceptDownloads: true,
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`]
  });
  t.after(async () => { await ctx.close(); fs.rmSync(profile, { recursive: true, force: true }); });
  ctx.setDefaultTimeout(5000);
  await ctx.route(/^https?:\/\/(?!localhost)/, r => r.abort());
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  const base = `chrome-extension://${sw.url().split('/')[2]}`;

  const page = await ctx.newPage();
  const errors = [], dialogs = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => { dialogs.push(d.message()); d.accept(page.answer); });
  await page.goto(`${base}/newtab/index.html`);
  await page.click('#btn-close-onboarding');

  // Run a function in the page with the extension's database: db((DB, arg) => …, arg)
  const db = (fn, arg) => page.evaluate(
    `import('/db/indexeddb.js').then(({ DB }) => (${fn})(DB, ${JSON.stringify(arg)}))`);
  const reload = async () => { await page.reload(); await page.waitForSelector('#workspace-container > *'); };
  return { ctx, base, page, db, reload, errors, dialogs };
}

const column = (page, title) => page.locator('.board-column', { has: page.locator('.board-header-title', { hasText: title }) });

const seed = (DB) => (async () => {
  const board = await DB.boards.create('Work');
  const first = await DB.pages.create(board.id, 'General');
  const second = await DB.pages.create(board.id, 'Second');
  const alpha = await DB.bookmarks.create(first.id, { url: 'https://alpha.example/', title: 'Alpha' });
  const beta = await DB.bookmarks.create(second.id, { url: 'https://beta.example/', title: 'Beta' });
  const gamma = await DB.bookmarks.create(second.id, { url: 'https://gamma.example/', title: 'Gamma' });
  return { board: board.id, first: first.id, second: second.id, alpha: alpha.id, beta: beta.id, gamma: gamma.id };
})();

// Where a bookmark is shown: "Board › Page", or null when it is invisible.
const placeOf = async (DB, id) => {
  const bk = await DB.bookmarks.get(id);
  const page = bk && !bk.trashed_at && await DB.pages.get(bk.page_id);
  const board = page && !page.trashed_at && await DB.boards.get(page.board_id);
  return board && !board.trashed_at ? `${board.title} › ${page.title}` : null;
};

describe('1. bookmarks are safe', { concurrency: 4 }, () => {
  test('hiding a Chrome folder board keeps every Chrome bookmark', async (t) => {
    const { page, reload } = await open(t);
    await page.evaluate(async () => {
      const f = await chrome.bookmarks.create({ parentId: '1', title: 'Nested' });
      await chrome.bookmarks.create({ parentId: f.id, title: 'Deep', url: 'https://deep.example/' });
      await chrome.bookmarks.create({ parentId: '1', title: 'Loose', url: 'https://loose.example/' });
    });
    await reload();
    await column(page, 'Bookmarks bar').locator('.board-header').click({ button: 'right' });
    await page.click('.context-menu button.danger');
    await column(page, 'Bookmarks bar').waitFor({ state: 'detached' });
    const urls = await page.evaluate(async () => (await chrome.bookmarks.search({})).filter(b => b.url).map(b => b.title).sort());
    assert.deepEqual(urls, ['Deep', 'Loose']);

    await page.click('#btn-open-settings');
    await page.click('#btn-reset-hidden-folders');
    await column(page, 'Bookmarks bar').waitFor();
  });

  test('a deleted page goes to Trash and comes back with its links', async (t) => {
    const { page, db, reload } = await open(t);
    const ids = await db(seed);
    await reload();
    await page.click(`.page-tab[data-page-id="${ids.second}"]`, { button: 'right' });
    await page.click('.context-menu button.danger');
    await page.locator(`.page-tab[data-page-id="${ids.second}"]`).waitFor({ state: 'detached' });

    await page.click('#btn-trash');
    const item = page.locator('.trash-item', { hasText: 'Second' });
    await item.locator('.btn-trash-restore').click();
    await page.click(`.page-tab[data-page-id="${ids.second}"]`);
    await page.locator('.bookmark-list.active-page', { hasText: 'Beta' }).waitFor();
  });

  test('a restored bookmark always lands on a visible board', async (t) => {
    const { db } = await open(t);
    const ids = await db(seed);
    await db(async (DB, ids) => {
      for (const id of [ids.alpha, ids.beta, ids.gamma]) await DB.bookmarks.softDelete(id);
      await DB.bookmarks.restore(ids.beta);     // page is live: goes home
      await DB.pages.softDelete(ids.second);
      await DB.bookmarks.restore(ids.gamma);    // page is in Trash
      await DB.boards.softDelete(ids.board);
      await DB.bookmarks.restore(ids.alpha);    // board is in Trash
      await DB.pages.restore(ids.second);       // page restored while its board is in Trash
    }, ids);
    assert.equal(await db(`async (DB, id) => (${placeOf})(DB, id)`, ids.gamma), 'Recovered › General');
    assert.equal(await db(`async (DB, id) => (${placeOf})(DB, id)`, ids.alpha), 'Recovered › General');
    assert.equal(await db(`async (DB, id) => (${placeOf})(DB, id)`, ids.beta), 'Recovered › Second');
    assert.equal(await db(async (DB) => (await DB.boards.getAll()).length), 1);
  });

  test('bookmarks lost by an older version are rescued at start-up', async (t) => {
    const { page, db, reload } = await open(t);
    await db(DB => DB.bookmarks.create('page_that_is_gone', { url: 'https://lost.example/', title: 'Lost' }));
    await reload();
    await column(page, 'Recovered').getByText('Lost').waitFor();
  });

  test('deleting a board for good also removes its trashed pages', async (t) => {
    const { page, db } = await open(t);
    const ids = await db(seed);
    await db(async (DB, ids) => { await DB.pages.softDelete(ids.second); await DB.boards.softDelete(ids.board); }, ids);
    await page.evaluate(id => import('/modules/privacy.js').then(m => m.permanentlyDeleteBoard(id)), ids.board);
    assert.equal(await db(async (DB) => (await DB.pages.getAll()).length), 0);
    assert.equal(await db(async (DB) => (await DB.bookmarks.getAll()).length), 0);
  });

  test('backup and restore bring everything back and keep newer items', async (t) => {
    const { page, db, reload, dialogs } = await open(t);
    const ids = await db(seed);
    await db(async (DB, ids) => { await DB.bookmarks.softDelete(ids.gamma); await DB.settings.set('scratchpad_text', 'hello'); }, ids);
    await reload();
    await page.click('#btn-open-settings');
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#btn-backup')]);
    assert.match(download.suggestedFilename(), /^BoardTab_backup_\d{4}-\d\d-\d\d\.json$/);
    const file = await download.path();
    const before = await db(DB => DB.dump());

    await db(async (DB, ids) => {
      await DB.pages.delete(ids.second);
      await DB.boards.hardDelete(ids.board);
      await DB.settings.set('scratchpad_text', '');
      await DB.boards.create('Newer');
    }, ids);
    await Promise.all([
      page.waitForEvent('load'),
      page.setInputFiles('#import-json-input', { name: 'b.json', mimeType: 'application/json', buffer: fs.readFileSync(file) })
    ]);
    await column(page, 'Work').waitFor();
    assert.ok(dialogs.some(d => /restore/i.test(d)));
    const after = await db(DB => DB.dump());
    for (const store of ['pages', 'bookmarks']) assert.deepEqual(after[store], before[store]);
    assert.deepEqual(after.boards.map(b => b.title).sort(), ['Newer', 'Work']);
    assert.equal(after.settings.find(s => s.key === 'scratchpad_text').value, 'hello');
  });

  test('a broken backup changes nothing', async (t) => {
    const { page, db, dialogs } = await open(t);
    await db(seed);
    const before = await db(DB => DB.dump());
    const good = { boards: [{ id: 'x', title: 'X', order: 0 }], pages: [], bookmarks: [], settings: [] };
    const broken = [
      { ...good, pages: undefined },
      { ...good, bookmarks: [{ id: 'b', page_id: 'p', title: 'no address' }] },
      { ...good, bookmarks: [{ id: 'b', page_id: 'p', title: 't', url: 'https://t.example/', tags: 'oops' }] }
    ];
    for (const [i, data] of broken.entries()) {
      await page.setInputFiles('#import-json-input', { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ type: 'backup', ...data })) });
      await assert.doesNotReject(async () => { while (dialogs.filter(d => /failed/i.test(d)).length <= i) await page.waitForTimeout(50); });
    }
    assert.deepEqual(await db(DB => DB.dump()), before);
  });
});

describe('2. daily fixes', { concurrency: 4 }, () => {
  test('a board stays on its open page, and + adds there', async (t) => {
    const { page, db, reload } = await open(t);
    const ids = await db(seed);
    await reload();
    await page.click(`.page-tab[data-page-id="${ids.second}"]`);
    const row = page.locator('.bookmark-item', { hasText: 'Gamma' });
    await row.hover();
    await row.locator('.delete').click();
    await row.waitFor({ state: 'detached' });
    assert.equal(await page.textContent('.page-tab.active'), 'Second');

    await column(page, 'Work').locator('[title="Add bookmark"]').click();
    await page.fill('#new-link-url', 'https://delta.example/');
    await page.click('#btn-confirm-add');
    await page.locator('.bookmark-list.active-page', { hasText: 'delta.example' }).waitFor();
  });

  test('a link saved from the popup appears without a reload', async (t) => {
    const { ctx, base, page, db, reload } = await open(t);
    await db(seed);
    await reload();
    const popup = await ctx.newPage();
    await popup.goto(`${base}/popup/quick-save-picker.html?title=FromPopup&url=${encodeURIComponent('https://popup.example/')}`);
    await popup.locator('#board-select option', { hasText: 'Work' }).waitFor({ state: 'attached' });
    await popup.waitForTimeout(200);
    await popup.click('#btn-save');
    await column(page, 'Work').getByText('FromPopup').waitFor();
  });

  test('overlapping renders do not show a board twice', async (t) => {
    const { page, db, reload } = await open(t);
    await db(seed);
    await reload();
    await page.evaluate(() => { for (let i = 0; i < 3; i++) window.dispatchEvent(new CustomEvent('boardtab:refresh')); });
    await page.waitForTimeout(500);
    assert.equal(await page.locator('.board-column').count(), 1);
  });

  test('new boards open in free space and keep their place', async (t) => {
    const { page, db, reload } = await open(t);
    await db(async (DB) => {
      for (let i = 0; i < 6; i++) {
        const b = await DB.boards.create('B' + i);
        const p = await DB.pages.create(b.id, 'General');
        await DB.bookmarks.createMany(p.id, Array.from({ length: i * 3 }, (_, n) => ({ url: `https://x.example/${i}/${n}`, title: 'L' + n })));
      }
    });
    await reload();
    const boxes = () => page.evaluate(() => [...document.querySelectorAll('.board-column')].map(c =>
      ({ x: c.offsetLeft, y: c.offsetTop, r: c.offsetLeft + c.offsetWidth, b: c.offsetTop + c.offsetHeight })));
    const first = await boxes();
    assert.equal(first.length, 6);
    for (const a of first) for (const b of first) {
      if (a !== b) assert.ok(a.r <= b.x || b.r <= a.x || a.b <= b.y || b.b <= a.y, 'boards overlap');
    }
    await reload();
    assert.deepEqual(await boxes(), first);
  });

  test('links of a deleted board leave search and can be imported again', async (t) => {
    const { page, db, reload } = await open(t);
    const ids = await db(seed);
    await db((DB, ids) => DB.boards.softDelete(ids.board), ids);
    await page.reload();
    await page.waitForSelector('.empty-hint');
    await page.fill('#search-input', 'alpha');
    await page.locator('.search-no-results').waitFor();
    const result = await page.evaluate(() => import('/modules/import.js').then(m => m.importFromHtmlFile(
      new File(['<dl><dt><a href="https://alpha.example/">Alpha</a></dl>'], 'b.html'))));
    assert.equal(result.bookmarksImported, 1);
  });

  test('Chrome import includes links that are not in a folder', async (t) => {
    const { page, db } = await open(t);
    const result = await page.evaluate(async () => {
      const f = await chrome.bookmarks.create({ parentId: '1', title: 'Recipes' });
      await chrome.bookmarks.create({ parentId: f.id, title: 'Soup', url: 'https://soup.example/' });
      await chrome.bookmarks.create({ parentId: '1', title: 'Loose', url: 'https://loose.example/' });
      return (await import('/modules/import.js')).importFromChromeBookmarks();
    });
    assert.equal(result.bookmarksImported, 2);
    assert.deepEqual((await db(DB => DB.boards.getAll())).map(b => b.title).sort(), ['Bookmarks bar', 'Recipes']);
  });

  test('a big JSON import keeps order and skips repeats', async (t) => {
    const { page, db } = await open(t);
    const result = await page.evaluate(async () => {
      const items = Array.from({ length: 1000 }, (_, i) => ({ url: `https://s.example/${i % 990}`, title: 't' + i }));
      return (await import('/modules/export.js')).importFromJson({ items });
    });
    assert.equal(result.bookmarksImported, 990);
    assert.equal(result.duplicatesSkipped, 10);
    const titles = await db(async (DB) => (await DB.bookmarks.getForPage((await DB.pages.getAll())[0].id)).map(b => b.title));
    assert.deepEqual(titles.slice(0, 3), ['t0', 't1', 't2']);
    assert.equal(titles.length, 990);
  });
});

describe('3. notes, tags and selecting many links', { concurrency: 4 }, () => {
  test('notes and tags show on the board, can be edited and searched', async (t) => {
    const { page, db, reload } = await open(t);
    const ids = await db(seed);
    await db(async (DB, id) => DB.bookmarks.save({ ...await DB.bookmarks.get(id), description: 'zebra <b>note</b>', tags: ['mytag'] }), ids.alpha);
    await reload();
    const row = page.locator('.bookmark-item', { hasText: 'Alpha' });
    await row.getByText('#mytag').waitFor();
    await row.getByText('zebra <b>note</b>').waitFor();
    await page.fill('#search-input', 'zebra');
    await page.locator('.search-result-item', { hasText: 'Alpha' }).waitFor();
    await page.fill('#search-input', '');

    await row.click({ button: 'right' });
    await page.locator('.context-menu button', { hasText: 'Edit note & tags' }).click();
    await page.locator('#details-modal').waitFor();
    assert.equal(await page.inputValue('#details-note'), 'zebra <b>note</b>');
    assert.equal(await page.inputValue('#details-tags'), '#mytag');
    await page.fill('#details-note', 'lion');
    await page.fill('#details-tags', 'Later, #work');
    await page.click('#btn-save-details');
    await row.getByText('#later').waitFor();
    await row.getByText('lion').waitFor();
    assert.deepEqual((await db((DB, id) => DB.bookmarks.get(id), ids.alpha)).tags, ['later', 'work']);
  });

  const many = async (DB) => {
    const a = await DB.boards.create('Inbox');
    const from = await DB.pages.create(a.id, 'General');
    const b = await DB.boards.create('Target');
    const to = await DB.pages.create(b.id, 'Keep');
    await DB.bookmarks.createMany(from.id, [1, 2, 3, 4, 5].map(n => ({ url: `https://n.example/${n}`, title: 'Link ' + n })));
    return { from: from.id, to: to.id };
  };
  const titles = (DB, pageId) => DB.bookmarks.getForPage(pageId).then(r => r.map(b => b.title));
  const pick = async (page, title, modifiers) => {
    const row = page.locator('.bookmark-item', { hasText: title });
    await row.hover();
    await row.locator('.bookmark-select').click({ modifiers });
  };

  test('select a range and move it to another board', async (t) => {
    const { ctx, page, db, reload } = await open(t);
    const ids = await db(many);
    await reload();
    await pick(page, 'Link 2');
    await pick(page, 'Link 4', ['Shift']);
    assert.match(await page.textContent('#selection-count'), /^3 /);
    // while selecting, a click on a link toggles it instead of opening it
    const tabs = ctx.pages().length;
    await page.locator('.bookmark-item', { hasText: 'Link 5' }).locator('.bookmark-title').click();
    assert.match(await page.textContent('#selection-count'), /^4 /);
    assert.equal(ctx.pages().length, tabs);

    await page.selectOption('#selection-move', ids.to);
    await column(page, 'Target').getByText('Link 5').waitFor();
    assert.deepEqual(await db(titles, ids.to), ['Link 2', 'Link 3', 'Link 4', 'Link 5']);
    assert.deepEqual(await db(titles, ids.from), ['Link 1']);
    assert.ok(await page.locator('#selection-bar').isHidden());
  });

  test('tag, delete and open several links; Esc cancels', async (t) => {
    const { ctx, page, db, reload } = await open(t);
    const ids = await db(many);
    await reload();
    page.answer = '#Read later';
    await pick(page, 'Link 1');
    await pick(page, 'Link 2');
    await page.click('#selection-bar [data-act="tag"]');
    await page.locator('.bookmark-item', { hasText: 'Link 2' }).getByText('#read').waitFor();

    await pick(page, 'Link 1');
    await page.keyboard.press('Escape');
    assert.ok(await page.locator('#selection-bar').isHidden());
    assert.equal(await page.locator('.bookmark-item.selected').count(), 0);

    await pick(page, 'Link 3');
    await pick(page, 'Link 4');
    await page.click('#selection-bar [data-act="delete"]');
    await page.locator('.bookmark-item', { hasText: 'Link 4' }).waitFor({ state: 'detached' });
    assert.deepEqual((await db(DB => DB.bookmarks.getTrashed())).map(b => b.title).sort(), ['Link 3', 'Link 4']);
    assert.deepEqual(await db(titles, ids.from), ['Link 1', 'Link 2', 'Link 5']);

    const tabs = ctx.pages().length;
    await pick(page, 'Link 1');
    await pick(page, 'Link 5');
    await page.click('#selection-bar [data-act="open"]');
    await page.waitForTimeout(400);
    assert.equal(ctx.pages().length, tabs + 2);
  });
});
