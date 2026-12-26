// Loads the real extension in Chromium, one throwaway profile per test.
// Run: node --test tests/extension.test.js   (needs Playwright)
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const EXT = path.resolve(__dirname, '..');

// Closing the guide saves that in the background; a reload within milliseconds would beat it
const guideSaved = (page) => page.waitForFunction(() => import('/db/indexeddb.js').then(({ DB }) => DB.settings.get('guide_seen')));

async function open(t, { ext = EXT, today = false, guide = false } = {}) {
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
  page.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
  await page.goto(`${base}/newtab/index.html`);
  await page.locator('#guide').waitFor();
  if (!guide) await page.click('#guide-close');

  // Run a function in the page with the extension's database: db((DB, arg) => …, arg)
  const db = (fn, arg) => page.evaluate(
    `import('/db/indexeddb.js').then(({ DB }) => (${fn})(DB, ${JSON.stringify(arg)}))`);
  if (!guide) await guideSaved(page);
  if (!today) await db(DB => DB.settings.set('today_added', true)); // no Today card, unless the test is about it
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
    const { page, db, reload } = await open(t);
    const ids = await db(seed);
    await db(async (DB, ids) => {
      await DB.bookmarks.softDelete(ids.gamma);
      await DB.settings.set('scratchpad_text', 'hello');
      await DB.settings.set('cards', [{ id: 'card_old', type: 'note', title: 'Old note', text: 'back' }]);
    }, ids);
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
      await DB.settings.set('cards', [{ id: 'card_new', type: 'note', title: 'Newer note', text: 'keep' }]);
    }, ids);
    await Promise.all([
      page.waitForEvent('load'),
      page.setInputFiles('#import-json-input', { name: 'b.json', mimeType: 'application/json', buffer: fs.readFileSync(file) })
        .then(() => page.click('#btn-review-apply'))
    ]);
    await column(page, 'Work').waitFor();
    const after = await db(DB => DB.dump());
    for (const store of ['pages', 'bookmarks']) assert.deepEqual(after[store], before[store]);
    assert.deepEqual(after.boards.map(b => b.title).sort(), ['Newer', 'Work']);
    assert.equal(after.settings.find(s => s.key === 'scratchpad_text').value, 'hello');
    for (const title of ['Old note', 'Newer note']) await column(page, title).waitFor();
    assert.ok(!JSON.parse(fs.readFileSync(file, 'utf8')).settings.some(s => s.key === 'link_opens')); // stays on this computer
  });

  test('a broken backup changes nothing', async (t) => {
    const { page, db } = await open(t);
    await db(seed);
    const before = await db(DB => DB.dump());
    const good = { boards: [{ id: 'x', title: 'X', order: 0 }], pages: [], bookmarks: [], settings: [] };
    const broken = [
      { ...good, pages: undefined },
      { ...good, bookmarks: [{ id: 'b', page_id: 'p', title: 'no address' }] },
      { ...good, bookmarks: [{ id: 'b', page_id: 'p', title: 't', url: 'https://t.example/', tags: 'oops' }] }
    ];
    for (const data of broken) {
      await page.setInputFiles('#import-json-input', { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ type: 'backup', ...data })) });
      await page.click('#btn-review-apply');
      await page.locator('#review-hint', { hasText: 'not a complete' }).waitFor();
      await page.click('#btn-review-close');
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

  test('an import file with wrong value types cannot break the boards', async (t) => {
    const { page, reload, errors } = await open(t);
    const file = {
      _boardtab_export_version: '1.0', type: 'page', page: { title: 'P' },
      bookmarks: [{ url: 'https://ok.example/', title: 7, tags: 'work', description: 5 }, { title: 'No address' }, null]
    };
    page.answer = '';
    await page.setInputFiles('#import-json-input', { name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
    await page.locator('.bookmark-item').first().waitFor();
    await reload();
    assert.deepEqual(await page.locator('.bookmark-title').allTextContents(), ['7']);
    await page.fill('#search-input', 'ok.example');
    await page.locator('.search-result-item').waitFor();
    assert.deepEqual(errors, []);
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

  test('one Settings button leads to all settings', async (t) => {
    const { page, db, reload, errors } = await open(t);
    await db(seed);
    await reload();
    const panel = page.locator('#settings-panel');
    const button = page.getByRole('button', { name: 'Settings', exact: true });
    assert.equal(await page.locator('.floating-settings-btn').count(), 1);
    await button.click();
    await panel.getByRole('heading', { name: 'Settings' }).waitFor();
    for (const name of ['Backup Now', 'Check for Updates', 'Upload Wallpaper', 'Light']) assert.ok(await panel.getByRole('button', { name, exact: true }).count(), name);

    // the layout
    await panel.getByLabel('Smooth Grid').check();
    await page.locator('.workspace.layout-grid').waitFor();
    assert.ok(await panel.getByRole('button', { name: 'Tidy Up' }).isHidden()); // only for the free canvas
    await reload();
    await page.locator('.workspace.layout-grid').waitFor();
    await button.click();
    await panel.getByLabel('Free Canvas').check();
    await panel.getByRole('button', { name: 'Tidy Up' }).click();
    await page.locator('#settings-panel.hidden').waitFor({ state: 'attached' }); // so that the tidy canvas can be seen

    // the clock: the same setting here and in the top bar
    await button.click();
    const clock = page.locator('#ambient-time');
    assert.match(await clock.textContent(), /[AP]M/);
    await panel.locator('label', { has: page.locator('#clock-24h-checkbox') }).click();
    await page.waitForFunction(() => /^\d\d:\d\d$/.test(document.getElementById('ambient-time').textContent));
    await reload();
    assert.match(await clock.textContent(), /^\d\d:\d\d$/);
    assert.ok(await page.locator('#clock-24h-checkbox').isChecked());
    await page.click('#ambient-clock-widget');
    assert.ok(!await page.locator('#clock-24h-checkbox').isChecked());

    // the weather
    await button.click();
    await panel.getByRole('button', { name: 'Weather City' }).click();
    await page.locator('.modal:not(.hidden)', { hasText: 'City' }).waitFor();
    await page.keyboard.press('Escape');
    assert.deepEqual(errors, []);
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
    await pick(page, 'Link 1');
    await pick(page, 'Link 2');
    await page.click('#selection-bar [data-act="tag"]');
    await page.fill('#rename-title-input', '#Read later');
    await page.click('#btn-confirm-rename');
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

// A copy of the extension with extra manifest entries, for permissions a test cannot click "Allow" on
function extensionWith(t, extra) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boardtab-ext-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const part of ['background', 'db', 'icons', 'modules', 'newtab', 'popup', 'sidepanel']) fs.cpSync(path.join(EXT, part), path.join(dir, part), { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
  for (const key in extra) manifest[key] = [...(manifest[key] || []), ...extra[key]];
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  return dir;
}

async function localSite(t, routes) {
  const server = http.createServer((req, res) => {
    const [status, body = '', headers = {}] = routes[req.url] || [404];
    if (!status) return; // never answers
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(body);
  });
  await new Promise(r => server.listen(0, 'localhost', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://localhost:${server.address().port}`;
}

const command = async (page, text) => {
  await page.keyboard.press('Control+k');
  await page.fill('#spotlight-input', '>' + text);
  await page.keyboard.press('Enter');
};

describe('4. Ctrl+K tools', { concurrency: 4 }, () => {
  test('duplicate links: keeps the copy with a note, moves the rest to Trash', async (t) => {
    const { page, db, reload } = await open(t);
    await db(async (DB) => {
      const b = await DB.boards.create('Work');
      const p = await DB.pages.create(b.id, 'General');
      const add = (url, title, extra) => DB.bookmarks.create(p.id, { url, title, ...extra });
      await add('https://same.example/', 'Oldest');
      await add('https://same.example', 'With note', { description: 'keep me' });
      await add('https://same.example/other', 'Different page');
    });
    await reload();
    await command(page, 'duplicate');
    await page.locator('#review-list .stash-tab-row').first().waitFor();
    assert.equal(await page.locator('#review-list .stash-tab-row').count(), 2);
    await page.click('#btn-review-apply');
    await page.locator('.bookmark-item', { hasText: 'Oldest' }).waitFor({ state: 'detached' });
    assert.deepEqual((await db(DB => DB.bookmarks.getTrashed())).map(b => b.title), ['Oldest']);
  });

  test('dead links: finds missing pages, asks permission first, removes only what is ticked', async (t) => {
    const site = await localSite(t, { '/ok': [200], '/moved': [302, '', { location: '/ok' }], '/broken': [500] });
    const { page, db, reload } = await open(t, { ext: extensionWith(t, { host_permissions: ['http://localhost/*'] }) });
    await db(async (DB, site) => {
      const b = await DB.boards.create('Work');
      const p = await DB.pages.create(b.id, 'General');
      await DB.bookmarks.createMany(p.id, [
        ...['ok', 'moved', 'broken', 'gone'].map(n => ({ url: `${site}/${n}`, title: n })),
        { url: 'http://localhost:1/', title: 'silent' }, { url: 'chrome://settings/', title: 'internal' }
      ]);
    }, site);
    await reload();
    await page.evaluate(() => {
      window.asked = [];
      chrome.permissions.request = async (p) => { window.asked.push(['request', ...p.origins]); return true; };
      chrome.permissions.remove = async (p) => { window.asked.push(['remove', ...p.origins]); return true; };
    });
    await command(page, 'dead links');
    assert.deepEqual(await page.evaluate(() => window.asked), []);
    await page.click('#btn-review-apply');
    await page.locator('#review-list .stash-tab-row').first().waitFor();
    const rows = await page.locator('#review-list .stash-tab-row').allInnerTexts();
    assert.equal(rows.length, 2);
    assert.match(rows[0], /gone[\s\S]*Page not found/);
    assert.match(rows[1], /silent[\s\S]*Could not reach/);
    assert.equal(await page.locator('#review-list input:checked').count(), 0);
    assert.deepEqual(await page.evaluate(() => window.asked), [['request', '*://*/*'], ['remove', '*://*/*']]);

    await page.locator('#review-list input').first().check();
    await page.click('#btn-review-apply');
    await page.locator('.bookmark-item', { hasText: 'gone' }).waitFor({ state: 'detached' });
    assert.deepEqual((await db(DB => DB.bookmarks.getTrashed())).map(b => b.title), ['gone']);
  });

  test('dead links: no connection does not call every link dead', async (t) => {
    const { page, db, reload } = await open(t, { ext: extensionWith(t, { host_permissions: ['http://localhost/*'] }) });
    await db(async (DB) => {
      const b = await DB.boards.create('Work');
      const p = await DB.pages.create(b.id, 'General');
      await DB.bookmarks.createMany(p.id, [1, 2].map(n => ({ url: `http://localhost:1/${n}`, title: 'L' + n })));
    });
    await reload();
    await page.evaluate(() => { chrome.permissions.request = chrome.permissions.remove = async () => true; });
    await command(page, 'dead links');
    await page.click('#btn-review-apply');
    await page.getByText(/check your internet connection/i).waitFor();
    assert.equal(await page.locator('#review-list .stash-tab-row').count(), 0);
  });

  test('dead links: Esc stops the check and gives the permission back', async (t) => {
    const site = await localSite(t, { '/slow': [null] });
    const { page, db, reload } = await open(t, { ext: extensionWith(t, { host_permissions: ['http://localhost/*'] }) });
    await db(async (DB, site) => {
      const b = await DB.boards.create('Work');
      const p = await DB.pages.create(b.id, 'General');
      await DB.bookmarks.createMany(p.id, [{ url: `${site}/slow`, title: 'Slow' }]);
    }, site);
    await reload();
    await page.evaluate(() => {
      chrome.permissions.request = async () => true;
      chrome.permissions.remove = async () => { window.removed = true; return true; };
    });
    await command(page, 'dead links');
    await page.click('#btn-review-apply');
    await page.waitForTimeout(200);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.removed);
    assert.ok(await page.locator('#review-modal').isHidden());
  });

  test('sort one board by name or newest', async (t) => {
    const { page, db, reload } = await open(t);
    const pageId = await db(async (DB) => {
      const b = await DB.boards.create('Work');
      const p = await DB.pages.create(b.id, 'General');
      const rows = await DB.bookmarks.createMany(p.id, ['Item 10', 'apple', 'Item 9'].map(title => ({ url: 'https://s.example/' + title, title })));
      for (const [i, bk] of rows.entries()) await DB.bookmarks.save({ ...bk, created_at: 1000 + i });
      return p.id;
    });
    await reload();
    const order = () => page.locator('.bookmark-title').allTextContents();
    await command(page, 'sort work name');
    await page.waitForFunction(() => document.querySelector('.bookmark-title').textContent === 'apple');
    assert.deepEqual(await order(), ['apple', 'Item 9', 'Item 10']);
    await command(page, 'sort work newest');
    await page.waitForFunction(() => document.querySelector('.bookmark-title').textContent === 'Item 9');
    assert.deepEqual(await order(), ['Item 9', 'apple', 'Item 10']);
    assert.ok(pageId);
  });

  test('back up now downloads the backup', async (t) => {
    const { page } = await open(t);
    const [download] = await Promise.all([page.waitForEvent('download'), command(page, 'backup now')]);
    assert.match(download.suggestedFilename(), /^BoardTab_backup_/);
  });
});

// Stands in for Chrome's on-device model: answers come from window.aiAnswer(promptText)
const stubAi = (ctx, state = 'available') => ctx.addInitScript((state) => {
  const log = window.aiLog = { created: [], prompts: [], destroyed: 0 };
  window.LanguageModel = class {
    static async availability() { return state; }
    static async create(options) {
      log.created.push(JSON.parse(JSON.stringify(options)));
      const monitor = new EventTarget();
      options.monitor?.(monitor);
      monitor.dispatchEvent(new ProgressEvent('downloadprogress', { loaded: 0.42, total: 1 }));
      if (window.aiCreate) await window.aiCreate();
      return new LanguageModel();
    }
    async clone() { return new LanguageModel(); }
    destroy() { log.destroyed++; }
    async prompt(text, options = {}) {
      log.prompts.push({ text, constraint: options.responseConstraint });
      return new Promise((resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(options.signal.reason));
        Promise.resolve().then(() => window.aiAnswer(text)).then(resolve, reject);
      });
    }
  };
}, state);

const messy = async (DB) => {
  const make = async (title, links) => {
    const b = await DB.boards.create(title);
    const p = await DB.pages.create(b.id, 'General');
    await DB.bookmarks.createMany(p.id, links.map(t => ({ url: `https://${t.toLowerCase()}.example/x?secret=1`, title: t })));
    return p.id;
  };
  return { inbox: await make('Inbox', ['Soup', 'Python', 'Strange', 'Mystery', 'Broken']), code: await make('Code', ['GitHub']), food: await make('Food', ['Recipes']) };
};
const inPage = (DB, id) => DB.bookmarks.getForPage(id).then(r => r.map(b => b.title));

describe('5. built-in AI', { concurrency: 4 }, () => {
  test('sort: suggests boards, moves only what is ticked, and can undo', async (t) => {
    const { ctx, page, db, reload } = await open(t);
    const ids = await db(messy);
    await stubAi(ctx);
    await reload();
    await page.evaluate(() => {
      window.aiAnswer = (text) => {
        if (text.includes('Broken')) throw new Error('model hiccup');
        return { Soup: '2', Python: '1', Strange: '0', Mystery: '99' }[Object.keys({ Soup: 1, Python: 1, Strange: 1, Mystery: 1 }).find(k => text.includes(k))];
      };
    });
    await command(page, 'sort inbox ai');
    assert.equal(await page.evaluate(() => window.aiLog.created.length), 0);
    await page.click('#btn-review-apply');
    await page.locator('#review-list .stash-tab-row').first().waitFor();
    const rows = await page.locator('#review-list .stash-tab-row').allInnerTexts();
    assert.equal(rows.length, 2);
    assert.match(rows[0], /Soup[\s\S]*Food › General/);
    assert.match(rows[1], /Python[\s\S]*Code › General/);
    assert.deepEqual(await db(inPage, ids.food), ['Recipes']); // nothing moves before the person agrees

    const log = await page.evaluate(() => window.aiLog);
    assert.match(log.created[0].initialPrompts[0].content, /1\. Code[\s\S]*GitHub[\s\S]*2\. Food[\s\S]*Recipes/);
    assert.deepEqual(log.prompts[0].constraint, { type: 'integer', minimum: 0, maximum: 2 });
    assert.ok(!JSON.stringify(log).includes('secret'));
    assert.equal(log.destroyed, 6); // five questions and the session

    await page.locator('#review-list input').nth(1).uncheck();
    await page.click('#btn-review-apply');
    await column(page, 'Food').getByText('Soup').waitFor();
    assert.deepEqual(await db(inPage, ids.food), ['Recipes', 'Soup']);
    assert.deepEqual(await db(inPage, ids.code), ['GitHub']);

    await page.click('#toast button'); // Undo
    await column(page, 'Inbox').getByText('Soup').waitFor();
    assert.deepEqual(await db(inPage, ids.inbox), ['Soup', 'Python', 'Strange', 'Mystery', 'Broken']);
  });

  test('sort: a computer that cannot run the AI gets a clear message', async (t) => {
    const { ctx, page, db, reload } = await open(t);
    await db(messy);
    await stubAi(ctx, 'unavailable');
    await reload();
    await command(page, 'sort inbox ai');
    await page.getByText(/built-in AI can't run/).waitFor();
    assert.ok(await page.locator('#btn-review-apply').isHidden());
  });

  test('sort: says so before downloading the model, and closing stops everything', async (t) => {
    const { ctx, page, db, reload, errors } = await open(t);
    const ids = await db(messy);
    await stubAi(ctx, 'downloadable');
    await reload();
    await page.evaluate(() => {
      window.aiCreate = () => new Promise(r => { window.finishDownload = r; });
      window.aiAnswer = () => new Promise(() => {});
    });
    await command(page, 'sort inbox ai');
    await page.locator('#review-hint', { hasText: /download/i }).waitFor();
    assert.equal(await page.evaluate(() => window.aiLog.created.length), 0);
    await page.click('#btn-review-apply');
    await page.locator('#review-hint', { hasText: '42%' }).waitFor();
    await page.evaluate(() => window.finishDownload());
    await page.waitForFunction(() => window.aiLog.prompts.length === 1);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.aiLog.destroyed === 2);
    assert.ok(await page.locator('#review-modal').isHidden());
    assert.equal(await page.evaluate(() => window.aiLog.prompts.length), 1);
    assert.equal((await db(inPage, ids.inbox)).length, 5);
    assert.deepEqual(errors, []);
  });

  const ENGLISH = `<nav>Menu</nav><main><h1>Bread</h1><p>${'This page explains how to bake good bread at home with flour, water and salt. '.repeat(8)}</p></main>`;
  const ARABIC = `<main><p>${'هذه الصفحة تشرح كيفية خبز الخبز الجيد في المنزل باستخدام الدقيق والماء والملح. '.repeat(8)}</p></main>`;

  // The save popup for a real page. Tests cannot click the toolbar button, so the site is allowed in the manifest instead.
  const popupFor = async (t, html, state) => {
    const site = await localSite(t, { '/page': [200, html] });
    const { ctx, base, db } = await open(t, { ext: extensionWith(t, { host_permissions: ['http://localhost/*'] }) });
    const boards = await db(seed);
    await stubAi(ctx, state);
    const tab = await ctx.newPage();
    await tab.goto(`${site}/page`);
    const popup = await ctx.newPage();
    await popup.goto(`${base}/popup/quick-save-picker.html`);
    const tabId = await popup.evaluate(site => chrome.tabs.query({ url: `${site}/*` }).then(([t]) => t.id), 'http://localhost');
    await popup.goto(`${base}/popup/quick-save-picker.html?title=Bread&url=${encodeURIComponent(`${site}/page`)}&tabId=${tabId}`);
    await popup.locator('#board-select option', { hasText: 'Work' }).waitFor({ state: 'attached' });
    await popup.waitForTimeout(200);
    await popup.evaluate(() => { window.aiAnswer = () => '  How to bake bread at home.  '; });
    await popup.click('#details-toggle');
    return { popup, tab, db, boards };
  };

  test('summarize: writes into the note, can be undone, and is saved', async (t) => {
    const { popup, db, boards } = await popupFor(t, ENGLISH);
    await popup.fill('#note-input', 'My own words');
    await popup.click('#btn-summarize');
    await popup.waitForFunction(() => document.getElementById('note-input').value.includes('How to bake'));
    assert.equal(await popup.inputValue('#note-input'), 'My own words\nHow to bake bread at home.');
    const log = await popup.evaluate(() => window.aiLog);
    assert.match(log.prompts[0].text, /bake good bread/);
    assert.ok(!log.prompts[0].text.includes('Menu'));
    assert.equal(log.destroyed, 1);

    await popup.click('#btn-summarize'); // now "Undo"
    assert.equal(await popup.inputValue('#note-input'), 'My own words');
    await popup.click('#btn-summarize');
    await popup.waitForFunction(() => document.getElementById('note-input').value.includes('How to bake'));
    await popup.click('#btn-save');
    await popup.locator('#saved-msg').waitFor();
    const saved = await db((DB, id) => DB.bookmarks.getForPage(id), boards.first);
    assert.equal(saved.at(-1).description, 'My own words\nHow to bake bread at home.');
  });

  test('summarize: Stop leaves the note alone and Save works again', async (t) => {
    const { popup } = await popupFor(t, ENGLISH);
    await popup.evaluate(() => { window.aiAnswer = () => new Promise(() => {}); });
    await popup.click('#btn-summarize');
    await popup.waitForFunction(() => window.aiLog.prompts.length === 1);
    assert.ok(await popup.locator('#btn-save').isDisabled());
    await popup.click('#btn-summarize');
    await popup.waitForFunction(() => window.aiLog.destroyed === 1);
    await popup.waitForFunction(() => !document.getElementById('btn-save').disabled);
    assert.equal(await popup.inputValue('#note-input'), '');
  });

  test('summarize: clear messages for a language it cannot read, a closed page, and a first download', async (t) => {
    const arabic = await popupFor(t, ARABIC);
    await arabic.popup.click('#btn-summarize');
    await arabic.popup.locator('#ai-hint', { hasText: /language/ }).waitFor();
    await arabic.tab.close();
    await arabic.popup.click('#btn-summarize');
    await arabic.popup.locator('#ai-hint', { hasText: /cannot read this page/ }).waitFor();
    assert.equal(await arabic.popup.evaluate(() => window.aiLog.created.length), 0);

    const { popup } = await popupFor(t, ENGLISH, 'downloadable');
    await popup.click('#btn-summarize');
    await popup.locator('#ai-hint', { hasText: /download/i }).waitFor();
    assert.equal(await popup.evaluate(() => window.aiLog.created.length), 0);
    await popup.click('#btn-summarize');
    await popup.waitForFunction(() => document.getElementById('note-input').value === 'How to bake bread at home.');
  });
});

describe('6. undo', { concurrency: 4 }, () => {
  const undo = (page) => page.click('#toast button');
  const inTrash = (DB) => Promise.all([DB.boards.getTrashed(), DB.pages.getTrashed(), DB.bookmarks.getTrashed()]).then(all => all.flat().map(x => x.title));

  test('a deleted link, page and board come back where they were', async (t) => {
    const { page, db, reload, dialogs } = await open(t);
    const ids = await db(seed);
    await reload();
    await page.click(`.page-tab[data-page-id="${ids.second}"]`);
    const rows = page.locator('.bookmark-list.active-page .bookmark-title');

    const beta = page.locator('.bookmark-item', { hasText: 'Beta' });
    await beta.hover();
    await beta.locator('.delete').click();
    await beta.waitFor({ state: 'detached' });
    await page.locator('#toast', { hasText: 'Beta' }).waitFor();
    await undo(page);
    await beta.waitFor();
    assert.deepEqual(await rows.allTextContents(), ['Beta', 'Gamma']);

    await page.click(`.page-tab[data-page-id="${ids.second}"]`, { button: 'right' });
    await page.click('.context-menu button.danger');
    await page.locator(`.page-tab[data-page-id="${ids.second}"]`).waitFor({ state: 'detached' });
    await column(page, 'Work').locator('.board-header').click({ button: 'right' });
    await page.click('.context-menu button.danger');
    await column(page, 'Work').waitFor({ state: 'detached' });
    assert.deepEqual((await db(inTrash)).sort(), ['Second', 'Work']);

    await page.keyboard.press('Control+z'); // newest first: the board, then its page
    await column(page, 'Work').waitFor();
    assert.deepEqual(await db(inTrash), ['Second']);
    await page.keyboard.press('Control+z');
    await page.locator(`.page-tab[data-page-id="${ids.second}"]`).waitFor();
    assert.deepEqual(await db(inTrash), []);
    assert.deepEqual(dialogs, []);
  });

  test('undo changes back only what the action changed', async (t) => {
    const { page, db, reload } = await open(t);
    const ids = await db(many);
    await reload();
    await pick(page, 'Link 2');
    await page.selectOption('#selection-move', ids.to);
    await column(page, 'Target').getByText('Link 2').waitFor();
    await db(async (DB, to) => { const [bk] = await DB.bookmarks.getForPage(to); await DB.bookmarks.save({ ...bk, title: 'New name', description: 'new note' }); }, ids.to);
    await undo(page);
    await column(page, 'Inbox').getByText('New name').waitFor();
    const back = await db((DB, id) => DB.bookmarks.getForPage(id), ids.from);
    assert.deepEqual(back.map(b => b.title), ['Link 1', 'New name', 'Link 3', 'Link 4', 'Link 5']);
    assert.equal(back[1].description, 'new note');
  });

  test('a drag, a sort and a tidy up can be taken back', async (t) => {
    const { page, db, reload } = await open(t);
    const ids = await db(many);
    await db(async (DB) => { for (const [i, bk] of (await DB.bookmarks.getAll()).sort((a, b) => a.order - b.order).entries()) await DB.bookmarks.save({ ...bk, created_at: 1000 + i }); });
    await reload();
    await page.locator('.bookmark-item', { hasText: 'Link 1' }).dragTo(column(page, 'Target').locator('.bookmark-list'));
    await column(page, 'Target').getByText('Link 1').waitFor();
    await undo(page);
    await column(page, 'Inbox').getByText('Link 1').waitFor();
    assert.deepEqual(await db(titles, ids.from), ['Link 1', 'Link 2', 'Link 3', 'Link 4', 'Link 5']);

    await command(page, 'sort inbox newest');
    await page.locator('#toast', { hasText: 'sorted by newest' }).waitFor();
    assert.deepEqual(await db(titles, ids.from), ['Link 5', 'Link 4', 'Link 3', 'Link 2', 'Link 1']);
    await undo(page);
    await page.locator('#toast', { hasText: 'Undone' }).waitFor();
    assert.deepEqual(await db(titles, ids.from), ['Link 1', 'Link 2', 'Link 3', 'Link 4', 'Link 5']);

    await db(async (DB) => { const all = await DB.settings.get('board_positions'); for (const id in all) all[id].x += 400; await DB.settings.set('board_positions', all); });
    await reload();
    const before = await db(DB => DB.settings.get('board_positions'));
    await page.keyboard.press('t');
    await page.locator('#toast', { hasText: 'Tidied' }).waitFor();
    assert.notDeepEqual(await db(DB => DB.settings.get('board_positions')), before);
    await undo(page);
    await page.locator('#toast', { hasText: 'Undone' }).waitFor();
    assert.deepEqual(await db(DB => DB.settings.get('board_positions')), before);
  });

  test('Chrome bookmarks and hidden folders come back too', async (t) => {
    const { page, reload } = await open(t);
    await page.evaluate(async () => {
      for (const n of ['One', 'Two', 'Three']) await chrome.bookmarks.create({ parentId: '1', title: n, url: `https://${n}.example/` });
    });
    await reload();
    const two = page.locator('.bookmark-item', { hasText: 'Two' });
    await two.hover();
    await two.locator('.delete').click();
    await two.waitFor({ state: 'detached' });
    await undo(page);
    await two.waitFor();
    assert.deepEqual(await page.locator('.bookmark-title').allTextContents(), ['One', 'Two', 'Three']);

    await column(page, 'Bookmarks bar').locator('.board-header').click({ button: 'right' });
    await page.click('.context-menu button.danger');
    await column(page, 'Bookmarks bar').waitFor({ state: 'detached' });
    await undo(page);
    await column(page, 'Bookmarks bar').waitFor();
  });

  test('cleared notes come back, and Ctrl+Z in a text box stays with the text', async (t) => {
    const { page, db, reload } = await open(t);
    const ids = await db(seed);
    await db(DB => DB.settings.set('scratchpad_text', 'old notes'));
    await reload();
    await page.locator('.bookmark-item', { hasText: 'Alpha' }).hover();
    await page.locator('.bookmark-item', { hasText: 'Alpha' }).locator('.delete').click();
    await page.click('#btn-notes-toggle');
    await page.fill('#scratchpad-textarea', 'old notes');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(200);
    assert.ok((await db((DB, id) => DB.bookmarks.get(id), ids.alpha)).trashed_at);

    await page.fill('#scratchpad-textarea', 'old notes');
    await page.click('#btn-scratchpad-clear');
    assert.equal(await page.inputValue('#scratchpad-textarea'), '');
    await page.fill('#scratchpad-textarea', 'typed since');
    await undo(page);
    await page.waitForFunction(() => document.getElementById('scratchpad-textarea').value === 'old notes\ntyped since');
    assert.equal(await db(DB => DB.settings.get('scratchpad_text')), 'old notes\ntyped since');
  });

  test('what cannot be undone still asks, in the app itself', async (t) => {
    const { ctx, page, db, reload, dialogs } = await open(t);
    await db(async (DB) => {
      const b = await DB.boards.create('Many'), p = await DB.pages.create(b.id, 'General');
      const rows = await DB.bookmarks.createMany(p.id, Array.from({ length: 10 }, (_, i) => ({ url: `https://m.example/${i}`, title: 'M' + i })));
      await DB.bookmarks.softDelete(rows[9].id);
    });
    await reload();
    const tabs = ctx.pages().length;
    await column(page, 'Many').locator('.board-header').hover();
    await column(page, 'Many').locator('.board-open-all-btn').click();
    await page.locator('#review-title', { hasText: 'Open 9 tabs?' }).waitFor();
    assert.equal(ctx.pages().length, tabs);
    await page.click('#btn-review-apply');
    await page.waitForTimeout(500);
    assert.equal(ctx.pages().length, tabs + 9);
    await page.bringToFront();

    await page.click('#btn-trash');
    await page.click('.btn-trash-delete');
    await page.click('#btn-review-close');
    assert.equal((await db(DB => DB.bookmarks.getTrashed())).length, 1);
    await page.click('.btn-trash-delete'); // the panel stayed open
    await page.click('#btn-review-apply');
    await page.locator('.trash-empty').waitFor();
    assert.deepEqual(dialogs, []);
  });

  test('no browser box is left in the code', () => {
    const files = ['modules', 'newtab', 'popup', 'sidepanel'].filter(d => fs.existsSync(path.join(EXT, d)))
      .flatMap(d => fs.readdirSync(path.join(EXT, d)).filter(f => f.endsWith('.js')).map(f => path.join(EXT, d, f)));
    for (const f of files) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /(^|[^.\w])(confirm|alert|prompt)\(/m, path.basename(f));
  });
});

// Adds a card from the + Card button and returns its column
const addCard = async (page, name) => {
  await page.click('#btn-add-card');
  await page.locator('.context-menu button', { hasText: name }).click();
  const card = page.locator('.live-card', { has: page.locator('.board-header-title', { hasText: name }) });
  await card.waitFor();
  return card;
};
const cardMenu = async (page, card, item) => {
  await card.locator('.board-header').click({ button: 'right' });
  await page.locator('.context-menu button', { hasText: item }).click();
};

describe('7. live cards', { concurrency: 4 }, () => {
  test('a to-do list: add, tick, remove, undo; it stays and moves like a board', async (t) => {
    const { page, db, reload } = await open(t);
    await db(seed);
    await reload();
    const card = await addCard(page, 'To-do List');
    for (const text of ['Milk', '<b>Bread</b>', 'Eggs']) { await page.keyboard.type(text); await page.keyboard.press('Enter'); } // the box is ready to type in
    await card.getByText('Milk').click();
    await card.locator('.scratchpad-todo-item', { hasText: 'Bread' }).hover();
    await card.locator('.scratchpad-todo-item', { hasText: 'Bread' }).locator('button').click();
    await card.getByText('<b>Bread</b>').waitFor({ state: 'detached' });
    await page.click('#toast button');
    await card.getByText('<b>Bread</b>').waitFor();
    assert.deepEqual(await card.locator('.scratchpad-todo-text').allTextContents(), ['Milk', '<b>Bread</b>', 'Eggs']);

    const box = await card.boundingBox();
    await page.mouse.move(box.x + 60, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(box.x + 260, box.y + 220, { steps: 5 });
    await page.mouse.up();
    await cardMenu(page, card, 'Rename');
    await page.fill('#rename-title-input', 'Shopping');
    await page.keyboard.press('Enter');
    const shopping = column(page, 'Shopping');
    await shopping.waitFor();
    await reload();
    const now = await shopping.boundingBox();
    assert.ok(Math.abs(now.x - box.x - 200) <= 20 && Math.abs(now.y - box.y - 200) <= 20);
    assert.ok(await shopping.locator('input[type="checkbox"]').first().isChecked());
    assert.equal(await shopping.locator('.scratchpad-todo-item').count(), 3);
  });

  test('a refresh while typing a note keeps the text and the cursor', async (t) => {
    const { page, db, reload } = await open(t);
    await db(seed);
    await reload();
    const card = await addCard(page, 'Sticky Note');
    await page.keyboard.type('Hello world');
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
    await db(DB => DB.boards.create('From elsewhere'));
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('boardtab:refresh')));
    await column(page, 'From elsewhere').waitFor();
    await page.keyboard.type('big ');
    assert.equal(await card.locator('textarea').inputValue(), 'Hello big world');
    await page.waitForTimeout(400);
    await reload();
    assert.equal(await card.locator('textarea').inputValue(), 'Hello big world');
  });

  test('two open pages do not overwrite each other', async (t) => {
    const { ctx, base, page, db, reload } = await open(t);
    await db(seed);
    await reload();
    const here = await addCard(page, 'To-do List');
    const other = await ctx.newPage();
    await other.goto(`${base}/newtab/index.html`);
    const there = other.locator('.live-card');
    await there.locator('input[type="text"]').fill('from there');
    await page.bringToFront();
    await here.locator('input[type="text"]').fill('from here');
    await page.keyboard.press('Enter');
    await there.getByText('from here').waitFor(); // while its own box is half filled in
    await other.bringToFront();
    assert.equal(await there.locator('input[type="text"]').inputValue(), 'from there');
    await there.locator('input[type="text"]').press('Enter');
    await here.getByText('from there').waitFor();
    assert.deepEqual(await here.locator('.scratchpad-todo-text').allTextContents(), ['from here', 'from there']);
  });

  test('the focus timer runs, pauses, survives a reload and rings', async (t) => {
    const { page, db, reload } = await open(t);
    await db(seed);
    await reload();
    const alarms = () => page.evaluate(() => chrome.alarms.getAll().then(all => all.filter(a => a.name !== 'update')));
    const card = await addCard(page, 'Focus Timer');
    await card.getByRole('button', { name: '5', exact: true }).click();
    await card.getByText('5:00').waitFor();
    await card.getByRole('button', { name: 'Start' }).click();
    await card.getByText('4:5').waitFor();
    const [alarm] = await alarms();
    assert.ok(Math.abs(alarm.scheduledTime - Date.now() - 300_000) < 10_000);
    await reload();
    await card.getByText('4:5').waitFor();
    await card.getByRole('button', { name: 'Pause' }).click();
    await card.getByRole('button', { name: 'Resume' }).waitFor();
    assert.deepEqual(await alarms(), []);

    await db(DB => DB.settings.update('cards', cards => cards.map(c => ({ ...c, left: 1500 }))));
    await reload();
    await card.getByRole('button', { name: 'Resume' }).click();
    await card.getByText('Time is up').waitFor();
    await page.waitForFunction(() => new Promise(r => chrome.notifications.getAll(all => r(Object.keys(all).some(k => k.startsWith('timer:'))))));
  });

  test('a countdown shows the days', async (t) => {
    const { page, db, reload } = await open(t);
    await db(seed);
    await reload();
    await page.click('#btn-add-card');
    await page.locator('.context-menu button', { hasText: 'Countdown' }).click();
    await page.fill('#rename-title-input', 'Holiday');
    await page.keyboard.press('Enter');
    const card = column(page, 'Holiday');
    const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    for (const [n, text] of [[200, '200 days left'], [1, '1 day left'], [0, 'Today'], [-3, '3 days ago']]) {
      await card.locator('input[type="date"]').fill(day(n));
      await card.getByText(text).waitFor();
    }
    await reload();
    await card.getByText('3 days ago').waitFor();
  });

  test('a deleted card goes to Trash and comes back in its place', async (t) => {
    const { page, db, reload } = await open(t);
    await db(seed);
    await reload();
    const card = await addCard(page, 'Sticky Note');
    await page.keyboard.type('keep me');
    await page.waitForTimeout(400);
    const box = await card.boundingBox();
    await cardMenu(page, card, 'Delete');
    await card.waitFor({ state: 'detached' });
    await reload(); // Undo is gone with the page, Trash is not
    await page.click('#btn-trash');
    await page.locator('.trash-item', { hasText: 'Sticky Note' }).locator('.btn-trash-restore').click();
    await card.waitFor();
    assert.equal(await card.locator('textarea').inputValue(), 'keep me');
    assert.deepEqual(await card.boundingBox(), box);
  });

  test('cards work with no boards, in the grid, and from Ctrl+K', async (t) => {
    const { page, db, reload, errors } = await open(t);
    await command(page, 'sticky');
    await page.locator('.live-card').waitFor();
    await db(seed);
    await db(DB => DB.settings.set('layout_mode', 'grid'));
    await reload();
    const note = await page.locator('.live-card').boundingBox();
    const board = await column(page, 'Work').boundingBox();
    await page.mouse.move(note.x + 60, note.y + 20);
    await page.mouse.down();
    await page.mouse.move(board.x + 80, board.y + 60, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(200);
    const order = await db(DB => DB.settings.get('column_order'));
    assert.match(order[0], /^card_/);
    await page.keyboard.press('Control+k');
    await page.fill('#spotlight-input', '#sticky');
    await page.locator('.spotlight-item', { hasText: 'Live Card' }).waitFor();
    assert.deepEqual(errors, []);
  });
});

describe('8. picture boards', { concurrency: 4 }, () => {
  const RED = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="red"/></svg>');
  const pictures = (page) => page.evaluate(() => chrome.storage.local.get(null).then(all => Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith('pic:')))));

  test('a board switches to pictures and back; links without one show a large icon', async (t) => {
    const { page, db, reload } = await open(t);
    const ids = await db(seed);
    await db((DB, ids) => DB.bookmarks.moveMany([ids.beta], ids.first), ids);
    await page.evaluate(RED => chrome.storage.local.set({ 'pic:https://alpha.example/': RED }), RED);
    await page.evaluate(() => chrome.bookmarks.create({ parentId: '1', title: 'Chrome link', url: 'https://c.example/' }));
    await reload();
    for (const name of ['Work', 'Bookmarks bar']) {
      await column(page, name).locator('.board-header').click({ button: 'right' });
      await page.locator('.context-menu button', { hasText: 'Show as Pictures' }).click();
      await page.locator('.view-pictures', { hasText: name }).waitFor();
    }
    await reload();
    const work = column(page, 'Work');
    assert.equal(await work.locator('.bookmark-item', { hasText: 'Alpha' }).locator('.bookmark-picture img').getAttribute('src'), RED);
    assert.match(await work.locator('.bookmark-item', { hasText: 'Beta' }).locator('.bookmark-picture img').getAttribute('src'), /_favicon.*size=64/);
    const [a, b] = [await work.locator('.bookmark-item', { hasText: 'Alpha' }).boundingBox(), await work.locator('.bookmark-item', { hasText: 'Beta' }).boundingBox()];
    assert.ok(b.x > a.x + a.width - 1 && Math.abs(a.y - b.y) < 2, 'side by side');
    assert.equal(await column(page, 'Bookmarks bar').locator('.bookmark-picture').count(), 1);
    assert.equal(await work.locator('.bookmark-list.hidden-page').isVisible(), false);

    await work.locator('.bookmark-item', { hasText: 'Alpha' }).click({ button: 'right' });
    await page.locator('.context-menu button', { hasText: 'Remove Picture' }).click();
    await work.locator('.bookmark-picture.is-icon').nth(1).waitFor();
    assert.deepEqual(await pictures(page), {});

    await work.locator('.board-header').click({ button: 'right' });
    await page.locator('.context-menu button', { hasText: 'Show as List' }).click();
    await work.locator('.bookmark-picture').first().waitFor({ state: 'detached' });
  });

  test('a link dropped between pictures lands there', async (t) => {
    const { page, db, reload } = await open(t);
    const ids = await db(many);
    await db(async (DB) => { for (const b of await DB.boards.getAll()) await DB.boards.save({ ...b, view: 'pictures' }); });
    await reload();
    const item = (n) => page.locator('.bookmark-item', { hasText: 'Link ' + n });
    const target = await item(2).boundingBox(); // right half of the first row
    await item(5).dragTo(item(2), { targetPosition: { x: 10, y: target.height / 2 } });
    await page.locator('#toast', { hasText: 'moved' }).waitFor();
    assert.deepEqual(await db(titles, ids.from), ['Link 1', 'Link 5', 'Link 2', 'Link 3', 'Link 4']);
    await item(3).dragTo(item(1), { targetPosition: { x: 10, y: 20 } });
    await page.waitForFunction(() => document.querySelector('.bookmark-title').textContent === 'Link 3');
  });

  test('saving from the popup keeps a small picture, unless it is switched off', async (t) => {
    const site = await localSite(t, { '/red': [200, '<body style="background:rgb(200,20,30)">'], '/private': [200, '<body>secret'] });
    const { ctx, base, page, db } = await open(t, { ext: extensionWith(t, { host_permissions: ['<all_urls>'] }) });
    await db(seed);
    const [sw] = ctx.serviceWorkers();
    const popupFor = async (path) => { // like the shortcut does: a small window next to the page
      const tab = await ctx.newPage();
      await tab.goto(site + path);
      await tab.bringToFront();
      const [popup] = await Promise.all([ctx.waitForEvent('page'), sw.evaluate(async ([base, url]) => {
        const [tab] = (await chrome.tabs.query({})).filter(t => t.url === url);
        chrome.windows.create({ url: `${base}/popup/quick-save-picker.html?title=T&url=${encodeURIComponent(url)}&tabId=${tab.id}`, type: 'popup', width: 400, height: 640 });
      }, [base, site + path])]);
      await popup.locator('#board-select option', { hasText: 'Work' }).waitFor({ state: 'attached' });
      await popup.waitForTimeout(300);
      return popup;
    };

    const first = await popupFor('/red');
    await first.click('#btn-save');
    await first.locator('#saved-msg').waitFor();
    const [[key, picture]] = Object.entries(await pictures(page));
    assert.equal(key, `pic:${site}/red`);
    assert.ok(picture.length < 40_000);
    const look = await page.evaluate(async (src) => {
      const img = new Image(); img.src = src; await img.decode();
      const c = new OffscreenCanvas(img.width, img.height).getContext('2d'); c.drawImage(img, 0, 0);
      return [img.width, [...c.getImageData(50, 50, 1, 1).data]];
    }, picture);
    assert.equal(look[0], 320);
    assert.ok(look[1][0] > 180 && look[1][1] < 50, `red, not ${look[1]}`);

    const second = await popupFor('/private');
    await second.uncheck('#picture-check');
    await second.click('#btn-save');
    await second.locator('#saved-msg').waitFor();
    assert.deepEqual(Object.keys(await pictures(page)), [key]);
    const third = await popupFor('/red');
    assert.equal(await third.isChecked('#picture-check'), false); // remembered
  });

  test('pictures of links that are gone are cleaned up at start-up', async (t) => {
    const { page, db, reload } = await open(t);
    const ids = await db(seed);
    await db((DB, id) => DB.bookmarks.softDelete(id), ids.beta); // in Trash: can still come back
    await page.evaluate(RED => chrome.storage.local.set({ other: 1, 'pic:https://alpha.example/': RED, 'pic:https://beta.example/': RED, 'pic:https://gone.example/': RED }), RED);
    await reload();
    await page.waitForFunction(() => chrome.storage.local.get('pic:https://gone.example/').then(r => !Object.keys(r).length));
    assert.deepEqual(Object.keys(await pictures(page)).sort(), ['pic:https://alpha.example/', 'pic:https://beta.example/']);
    assert.equal(await page.evaluate(() => chrome.storage.local.get('other').then(r => r.other)), 1);
  });
});

describe('9. side panel and tab groups', { concurrency: 4 }, () => {
  // The panel's page in a background tab, with a web page in front of it
  const openPanel = async (t, options) => {
    const site = await localSite(t, { '/a': [200, '<title>Bread at home</title>'], '/b': [200, '<title>Second page</title>'] });
    const all = await open(t, options);
    const ids = await all.db(seed);
    await all.reload();
    const panel = await all.ctx.newPage();
    panel.on('pageerror', e => all.errors.push(e.message));
    await panel.goto(`${all.base}/sidepanel/index.html`);
    const tab = await all.ctx.newPage();
    await tab.goto(`${site}/a`);
    await tab.bringToFront();
    await panel.locator('#this-title', { hasText: 'Bread at home' }).waitFor();
    return { ...all, site, ids, panel, tab };
  };

  test('the panel adds the page in front of it with one click, and can undo', async (t) => {
    const { panel, page, tab, db, ids, site, errors } = await openPanel(t, { ext: extensionWith(t, { host_permissions: ['<all_urls>'] }) });
    await panel.selectOption('#target', { label: 'Work › Second' });
    await panel.click('#btn-add');
    await panel.locator('#this-place', { hasText: 'Work › Second' }).waitFor();
    await panel.locator('.panel-list a', { hasText: 'Bread at home' }).waitFor({ state: 'attached' });
    await page.locator('.bookmark-item', { hasText: 'Bread at home' }).waitFor({ state: 'attached' }); // the open Board Tab page follows
    assert.equal(Object.keys(await panel.evaluate(() => chrome.storage.local.get(null))).filter(k => k.startsWith('pic:')).length, 1);

    await panel.click('#toast button');
    await panel.locator('.panel-list a', { hasText: 'Bread at home' }).waitFor({ state: 'detached' });
    assert.ok(await panel.locator('#btn-add').isVisible());
    assert.equal((await db(DB => DB.bookmarks.getAll())).length, 3);

    await tab.goto(`${site}/b`); // it follows the page
    await panel.locator('#this-title', { hasText: 'Second page' }).waitFor();
    assert.equal(await panel.inputValue('#target'), ids.second); // and remembers the place
    await tab.goto('about:blank');
    await panel.locator('#btn-add').waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
  });

  test('the panel searches, follows changes made elsewhere, and works with no boards', async (t) => {
    const { panel, page, db, ids } = await openPanel(t);
    await panel.fill('#panel-search', 'gamma');
    await panel.locator('.panel-list a', { hasText: 'Gamma' }).waitFor();
    assert.equal(await panel.locator('.panel-list a').count(), 1);
    assert.match(await panel.locator('.panel-list a').innerText(), /Work › Second/);
    await panel.fill('#panel-search', '');
    await panel.locator('summary', { hasText: 'Work' }).click();
    await panel.locator('a', { hasText: 'Alpha' }).waitFor();
    await db(async (DB, id) => { const bk = await DB.bookmarks.get(id); await DB.bookmarks.save({ ...bk, title: '<i>Renamed</i>' }); }, ids.alpha);
    await panel.locator('a', { hasText: '<i>Renamed</i>' }).waitFor(); // its board stayed open
    await db((DB, id) => DB.boards.softDelete(id), ids.board);
    await panel.locator('summary').waitFor({ state: 'detached' });
    await panel.click('#btn-add');
    await column(page, 'My Links').getByText('Bread at home').waitFor();
  });

  test('the real side panel opens from Ctrl+K', async (t) => {
    const { page, ctx } = await open(t);
    await command(page, 'side panel');
    const [sw] = ctx.serviceWorkers();
    const count = () => sw.evaluate(() => chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] }).then(r => r.length));
    for (let i = 0; i < 30 && !await count(); i++) await page.waitForTimeout(100);
    assert.equal(await count(), 1);
  });

  test('a board opens as a tab group, and a group is saved as a board', async (t) => {
    const { ctx, page, db, reload } = await open(t);
    const ids = await db(seed);
    await reload();
    await page.click(`.page-tab[data-page-id="${ids.second}"]`);
    await column(page, 'Work').locator('.board-header').click({ button: 'right' });
    await page.locator('.context-menu button', { hasText: 'Open as Tab Group' }).click();
    await page.waitForFunction(() => chrome.tabGroups.query({ title: 'Work › Second' }).then(g => g.length === 1));
    // Blocked pages have no address for a moment, between failing and showing the error
    await page.waitForFunction(async () => (await chrome.tabs.query({ groupId: (await chrome.tabGroups.query({}))[0].id })).filter(t => t.url).length === 2);

    await page.bringToFront();
    await page.click('#btn-stash-tabs');
    const option = page.locator('#stash-source option', { hasText: 'Work › Second (2)' });
    await page.selectOption('#stash-source', await option.getAttribute('value'));
    assert.equal(await page.locator('.stash-tab-row').count(), 2);
    assert.equal(await page.inputValue('#stash-board-title'), 'Work › Second');
    await page.fill('#stash-board-title', 'From group');
    await page.check('#stash-close-tabs-checkbox');
    await page.click('#btn-confirm-stash');
    await column(page, 'From group').waitFor();
    assert.equal(await column(page, 'From group').locator('.bookmark-item').count(), 2);
    await page.waitForFunction(() => chrome.tabGroups.query({}).then(g => !g.length));

    await page.click('#btn-stash-tabs'); // no groups left: no choice to make
    assert.ok(await page.locator('#stash-source').isHidden());
  });
});

describe('10. reminders and the Today card', { concurrency: 4 }, () => {
  const DAY = 86_400_000;
  const today = (page) => page.locator('.live-card', { has: page.locator('.board-header-title', { hasText: 'Today' }) });
  const remind = async (page, row, item) => {
    await row.click({ button: 'right' });
    await page.locator('.context-menu button', { hasText: 'Remind Me' }).click();
    await page.locator('.context-menu button', { hasText: item }).click();
  };
  const usedLongAgo = async (DB, ids) => { // counting began 100 days ago, everything was saved 200 days ago
    const now = Date.now(), DAY = 86_400_000;
    await DB.settings.set('link_opens', { since: now - 100 * DAY, urls: { 'https://gamma.example/': [3, now - 2 * DAY] } });
    for (const [i, id] of [ids.alpha, ids.beta, ids.gamma].entries()) await DB.bookmarks.save({ ...await DB.bookmarks.get(id), created_at: now - (200 - i) * DAY });
  };

  test('tonight, tomorrow and next week are the right times', async (t) => {
    const { page } = await open(t);
    const times = (...now) => page.evaluate((now) => import('/modules/reminders.js').then(m => m.remindTimes(new Date(...now)).map(({ label, at }) => {
      const d = new Date(at);
      return `${label} ${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
    })), now);
    assert.deepEqual(await times(2026, 11, 26, 10, 0), ['Tonight 12/26 20:00', 'Tomorrow 12/27 9:00', 'Next week 1/2 9:00']);
    assert.deepEqual(await times(2026, 11, 31, 23, 30), ['In 1 hour 1/1 0:30', 'Tomorrow 1/1 9:00', 'Next week 1/7 9:00']);
  });

  test('a reminder for a board link and a Chrome link: set, shown, undone, removed', async (t) => {
    const { page, db, reload } = await open(t, { today: true });
    await db(seed);
    await page.evaluate(() => chrome.bookmarks.create({ parentId: '1', title: 'Chrome link', url: 'https://c.example/' }));
    await reload();
    const alarms = () => page.evaluate(() => chrome.alarms.getAll().then(all => all.filter(a => a.name !== 'update').length));
    const row = (name) => page.locator('.bookmark-item', { hasText: name });
    await remind(page, row('Alpha'), 'Tomorrow');
    await today(page).getByText('Alpha').waitFor();
    assert.equal(await alarms(), 1);
    await page.click('#toast button');
    await today(page).getByText('Alpha').waitFor({ state: 'detached' });
    assert.equal(await alarms(), 0);

    await remind(page, row('Alpha'), 'Tomorrow');
    await remind(page, row('Alpha'), 'Next week'); // replaces the first
    await remind(page, row('Chrome link'), 'Tomorrow');
    await today(page).getByText('Chrome link').waitFor();
    await reload();
    await today(page).getByText('Chrome link').waitFor();
    assert.deepEqual(await today(page).locator('.bookmark-title').allTextContents(), ['Chrome link', 'Alpha']); // soonest first
    assert.equal(await alarms(), 2);
    await today(page).locator('.today-row', { hasText: 'Chrome link' }).getByRole('button', { name: 'Remove reminder' }).click();
    await today(page).getByText('Chrome link').waitFor({ state: 'detached' });
    await remind(page, row('Alpha'), 'Remove');
    await today(page).getByText('Alpha').waitFor({ state: 'detached' });
    assert.equal(await alarms(), 0);
  });

  test('a reminder rings once, also when its time passed while Chrome was closed, and is done when the link opens', async (t) => {
    const { ctx, page, db, reload } = await open(t, { today: true });
    const ids = await db(seed);
    await db((DB, id) => DB.bookmarks.softDelete(id), ids.beta);
    await reload();
    await page.evaluate(ids => import('/modules/alarms.js').then(async ({ putReminder }) => {
      for (const id of [ids.alpha, ids.beta]) await putReminder(id, { id, at: Date.now() - 1000, rung: false });
    }), ids);
    const shown = () => page.evaluate(() => chrome.notifications.getAll().then(Object.keys));
    await today(page).locator('.today-row.due', { hasText: 'Alpha' }).waitFor();
    await page.waitForFunction(() => chrome.alarms.getAll().then(all => all.every(a => a.name === 'update'))); // both went off
    await page.waitForFunction(() => import('/db/indexeddb.js').then(m => m.DB.settings.get('reminders')).then(all => all.every(r => r.rung)));
    assert.deepEqual(await shown(), [`reminder:${ids.alpha}`]); // Beta is in Trash

    const [sw] = ctx.serviceWorkers();
    const [tab] = await Promise.all([ctx.waitForEvent('page'), sw.evaluate(id => chrome.notifications.onClicked.dispatch(id), `reminder:${ids.alpha}`)]);
    await today(page).getByText('Alpha').first().waitFor(); // now under "most used"
    await today(page).locator('.today-row.due').waitFor({ state: 'detached' });
    assert.match(await sw.evaluate(async () => (await chrome.tabs.query({})).map(t => t.url || t.pendingUrl).join()), /alpha\.example/);
    assert.deepEqual(await shown(), []);
    await tab.close();
  });

  test('opened links are counted everywhere, and the most used come first', async (t) => {
    const { base, page, db, reload } = await open(t, { today: true });
    await db(seed);
    await reload();
    const counts = () => db(async DB => Object.fromEntries(Object.entries((await DB.settings.get('link_opens')).urls).map(([u, [n]]) => [new URL(u).host[0], n])));
    const until = async (want) => { for (let i = 0; i < 30 && JSON.stringify(await counts()) !== JSON.stringify(want); i++) await page.waitForTimeout(100); assert.deepEqual(await counts(), want); };
    await page.locator('.bookmark-item a', { hasText: 'Alpha' }).click(); // leaves this page
    await page.waitForURL(url => !url.href.startsWith(base)).catch(() => {});
    await page.goto(`${base}/newtab/index.html`);
    await until({ a: 1 });
    await page.locator('.bookmark-item a', { hasText: 'Alpha' }).click({ modifiers: ['Control'] });
    await until({ a: 2 });
    await page.fill('#search-input', 'gamma');
    await page.locator('.search-result-item').click({ button: 'middle' });
    await until({ a: 2, g: 1 });
    await column(page, 'Work').locator('.board-open-all-btn').click();
    await until({ a: 3, g: 1 });
    await page.keyboard.press('Control+k');
    await page.fill('#spotlight-input', 'beta');
    await page.keyboard.press('Enter');
    await until({ a: 3, g: 1, b: 1 });
    await page.bringToFront();
    await page.locator('.bookmark-item', { hasText: 'Alpha' }).locator('.bookmark-select').click();
    await page.locator('.bookmark-item a', { hasText: 'Alpha' }).click(); // only unticks it
    await reload();
    assert.equal(await today(page).locator('.bookmark-title').first().textContent(), 'Alpha');
    await until({ a: 3, g: 1, b: 1 });
  });

  test('tasks can be ticked from Today', async (t) => {
    const { page, db, reload } = await open(t, { today: true });
    await db(seed);
    await db(async (DB) => {
      await DB.settings.set('scratchpad_todos', [{ id: 'a', text: 'Call home', done: false }, { id: 'b', text: 'Old', done: true }]);
      await DB.settings.set('cards', [{ id: 'card_1', type: 'todo', title: 'Shopping', items: [{ id: 'm', text: 'Milk', done: false }] }]);
    });
    await reload();
    assert.deepEqual(await today(page).locator('.scratchpad-todo-text').allTextContents(), ['Call home', 'Milk']);
    await today(page).getByText('Milk').click();
    await today(page).getByText('Milk').waitFor({ state: 'detached' });
    assert.ok(await column(page, 'Shopping').locator('input[type="checkbox"]').isChecked());
    await today(page).getByText('Call home').click();
    await page.locator('#scratchpad-todo-badge').waitFor({ state: 'hidden' });
    await page.keyboard.press('Control+z');
    await today(page).getByText('Call home').waitFor();
    await column(page, 'Shopping').locator('.scratchpad-todo-input').fill('Eggs');
    await page.keyboard.press('Enter');
    await today(page).getByText('Eggs').waitFor();
  });

  test('links not opened in 90 days: keep, move or trash, one at a time', async (t) => {
    const { page, db, reload } = await open(t, { today: true });
    const ids = await db(seed);
    await db(usedLongAgo, ids);
    await reload();
    const old = today(page).locator('.today-old');
    await old.getByText('Alpha').waitFor();
    assert.match(await old.innerText(), /2 links/i);
    await old.getByRole('button', { name: 'Keep' }).click();
    await old.getByText('Beta').waitFor();
    await old.locator('select').selectOption(ids.first);
    await old.waitFor({ state: 'detached' }); // Gamma was opened two days ago
    assert.equal((await db((DB, id) => DB.bookmarks.get(id), ids.beta)).page_id, ids.first);
    await page.keyboard.press('Control+z');
    await old.getByText('Beta').waitFor();
    await old.getByRole('button', { name: 'Trash' }).click();
    await old.waitFor({ state: 'detached' });
    assert.ok((await db((DB, id) => DB.bookmarks.get(id), ids.beta)).trashed_at);
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await old.getByText('Alpha').waitFor(); // undoing Keep works too
    await reload();
    await old.getByText('Alpha').waitFor();
  });

  test('the Today card comes once, says when old links will show, and stays away when deleted', async (t) => {
    const { page, db, reload } = await open(t, { today: true });
    await page.reload();
    await page.locator('.empty-hint').waitFor(); // nothing to show yet
    await db(seed);
    await reload();
    await today(page).waitFor();
    const date = await page.evaluate(() => new Date(Date.now() + 90 * 86400000).toLocaleDateString([], { month: 'long', day: 'numeric' }));
    assert.match(await today(page).innerText(), new RegExp(date));
    await cardMenu(page, today(page), 'Delete');
    await today(page).waitFor({ state: 'detached' });
    await reload();
    await page.waitForTimeout(300);
    assert.equal(await today(page).count(), 0);
    await addCard(page, 'Today');
  });
});

describe('11. ask Board Tab and suggest tags', { concurrency: 4 }, () => {
  const ask = async (page, question) => {
    await command(page, 'ask board');
    await page.fill('#rename-title-input', question);
    await page.keyboard.press('Enter');
  };
  // Stand-in for the model: reads the request by its first word, then picks the links whose line holds one of the words
  const answers = (page, { action, board = 0, words }) => page.evaluate(({ action, board, words }) => {
    window.aiAnswer = (text) => /^\d+\. /m.test(text)
      ? JSON.stringify([...text.matchAll(/^(\d+)\. (.*)$/gm)].filter(([, , line]) => words.some(w => line.includes(w))).map(m => Number(m[1])))
      : JSON.stringify({ action, board });
  }, { action, board, words });
  const rows = (page) => page.locator('#review-list .stash-tab-row');

  test('find: looks through boards and Chrome folders, opens what is ticked', async (t) => {
    const { ctx, page, db, reload } = await open(t);
    await stubAi(ctx);
    await db(messy);
    await page.evaluate(() => chrome.bookmarks.create({ parentId: '1', title: 'Soup from Chrome', url: 'https://chromesoup.example/' }));
    await reload();
    await answers(page, { action: 'find', words: ['Soup'] });
    await page.keyboard.press('Control+k');
    await page.fill('#spotlight-input', 'find the soup recipe');
    await page.locator('.spotlight-item', { hasText: 'Ask Board Tab' }).click();
    await rows(page).nth(1).waitFor();
    assert.equal(await rows(page).count(), 2);
    assert.ok(!JSON.stringify(await page.evaluate(() => window.aiLog)).includes('secret'));
    await rows(page).filter({ hasText: 'Chrome' }).locator('input').check();
    const [tab] = await Promise.all([ctx.waitForEvent('page'), page.click('#btn-review-apply')]);
    await page.waitForFunction(() => chrome.tabs.query({}).then(all => all.some(t => (t.url || t.pendingUrl || '').includes('chromesoup'))));
    await tab.close();
    assert.equal(await page.evaluate(() => window.aiLog.destroyed), 3); // the request, the one batch, its session
  });

  test('move: shows the links first, moves only what is ticked, can undo', async (t) => {
    const { ctx, page, db, reload } = await open(t);
    await stubAi(ctx);
    const ids = await db(messy);
    await db(async (DB, id) => DB.bookmarks.createMany(id, Array.from({ length: 20 }, (_, i) => ({ url: `https://m.example/${i}`, title: 'More ' + i }))), ids.code);
    await reload();
    await page.evaluate(() => { window.aiAnswer = () => { throw new Error('not yet'); }; });
    await answers(page, { action: 'move', board: 3, words: ['Soup', 'Python', 'Recipes', 'More 19'] });
    await ask(page, 'move the good ones to Food');
    await rows(page).nth(2).waitFor();
    const text = (await rows(page).allInnerTexts()).join('\n');
    assert.match(text, /Soup[\s\S]*Python[\s\S]*More 19/); // the second batch of 20 too
    assert.ok(!text.includes('Recipes')); // is there already
    assert.deepEqual(await db(inPage, ids.food), ['Recipes']);
    await rows(page).filter({ hasText: 'Python' }).locator('input').uncheck();
    await page.click('#btn-review-apply');
    await column(page, 'Food').getByText('More 19').waitFor();
    assert.deepEqual(await db(inPage, ids.food), ['Recipes', 'Soup', 'More 19']);
    await page.click('#toast button');
    await column(page, 'Inbox').getByText('Soup').waitFor();
    assert.deepEqual(await db(inPage, ids.food), ['Recipes']);
  });

  test('ask: unclear requests, no board, nothing found, and nonsense answers change nothing', async (t) => {
    const { ctx, page, db, reload } = await open(t);
    await stubAi(ctx);
    await db(messy);
    await reload();
    const before = await db(DB => DB.dump());
    const hint = page.locator('#review-hint');
    await answers(page, { action: 'other', words: [] });
    await ask(page, 'what is the weather');
    await hint.getByText('find the bread recipe').waitFor();
    await page.click('#btn-review-close');
    for (const board of [0, 99]) {
      await answers(page, { action: 'move', board, words: ['Soup'] });
      await ask(page, 'move soup somewhere');
      await hint.getByText('which board').waitFor();
      await page.click('#btn-review-close');
    }
    await page.evaluate(() => { window.aiAnswer = (text) => /^1\. /.test(text) ? '[0, 77, "1", null, 2.5]' : '{"action":"find","board":0}'; });
    await ask(page, 'find a thing please');
    await hint.getByText('Nothing').waitFor();
    await page.click('#btn-review-close');
    assert.deepEqual(await db(DB => DB.dump()), before);
  });

  test('ask: no AI on this computer, and a download is only started after a click', async (t) => {
    const { ctx, page, db, reload } = await open(t);
    await db(messy);
    await page.evaluate(() => { delete window.LanguageModel; });
    await ctx.addInitScript(() => { delete window.LanguageModel; });
    await reload();
    await page.keyboard.press('Control+k');
    await page.fill('#spotlight-input', 'find the soup recipe');
    assert.equal(await page.locator('.spotlight-item', { hasText: 'Ask Board Tab' }).count(), 0);
    await page.keyboard.press('Escape');
    await ask(page, 'find soup');
    await page.locator('#review-hint', { hasText: "can't run on this computer" }).waitFor();

    await stubAi(ctx, 'downloadable');
    await reload();
    await answers(page, { action: 'find', words: ['Soup'] });
    await ask(page, 'find soup');
    await page.locator('#review-hint', { hasText: 'has to download' }).waitFor();
    assert.equal(await page.evaluate(() => window.aiLog.created.length), 0);
    await page.click('#btn-review-apply');
    await rows(page).first().waitFor();
  });

  test('suggest tags: only untagged links, clean tags, ticked ones only, can undo', async (t) => {
    const { ctx, page, db, reload } = await open(t);
    await stubAi(ctx);
    const ids = await db(messy);
    await db(async (DB, id) => { const [soup] = await DB.bookmarks.getForPage(id); await DB.bookmarks.save({ ...soup, tags: ['cooking'] }); }, ids.inbox);
    await reload();
    await page.evaluate(() => {
      window.aiAnswer = (text) => {
        if (text.includes('Broken')) throw new Error('model hiccup');
        if (text.includes('Python')) return '["#Code", "Machine learning", "code", "third", "fourth"]';
        if (text.includes('Strange')) return '["  ", 5, null]';
        return '["odd", "' + 'x'.repeat(200) + '"]';
      };
    });
    await command(page, 'suggest tags inbox');
    await page.click('#btn-review-apply');
    await rows(page).nth(1).waitFor();
    const text = await rows(page).allInnerTexts();
    assert.equal(text.length, 2);
    assert.match(text[0], /Python[\s\S]*#code #machine-learning #third/);
    assert.ok(!text[0].includes('fourth'));
    assert.match(await page.evaluate(() => window.aiLog.created[0].initialPrompts[0].content), /cooking/); // tags already in use come first
    await rows(page).nth(1).locator('input').uncheck();
    await page.click('#btn-review-apply');
    await column(page, 'Inbox').getByText('#machine-learning').waitFor();
    const tags = () => db(async (DB, id) => (await DB.bookmarks.getForPage(id)).map(b => (b.tags || []).join()), ids.inbox);
    assert.deepEqual(await tags(), ['cooking', 'code,machine-learning,third', '', '', '']);
    await page.click('#toast button');
    await column(page, 'Inbox').getByText('#machine-learning').waitFor({ state: 'detached' });
    assert.deepEqual(await tags(), ['cooking', '', '', '', '']);
  });
});

describe('12. the guide', { concurrency: 4 }, () => {
  const step = (page, title) => page.locator('#guide', { hasText: title }).waitFor();

  test('a new person does every step on the real page, and it does not come back', async (t) => {
    const { page, db, reload, errors } = await open(t, { guide: true });
    await step(page, 'Welcome to Board Tab');
    await page.click('#guide-next');
    await step(page, 'Make a board');
    const ring = await page.locator('.guide-ring').boundingBox();
    const button = await page.locator('#btn-add-board').boundingBox();
    assert.ok(Math.abs(ring.x + ring.width / 2 - button.x - button.width / 2) < 2, 'points at the button');
    await page.click('#btn-add-board');
    await page.fill('#new-board-title', 'Kitchen');
    await page.keyboard.press('Enter');
    await step(page, 'Add a link');
    await column(page, 'Kitchen').locator('.board-header-btn[title="Add bookmark"]').click();
    await page.fill('#new-link-url', 'https://bread.example/');
    await page.click('#btn-confirm-add');
    await step(page, 'Right-click a link');
    await page.locator('.bookmark-item').click({ button: 'right' });
    await page.waitForTimeout(1500);
    await step(page, 'Right-click a link'); // waits while the menu is open
    await page.mouse.click(1200, 700);
    await step(page, 'pictures');
    await column(page, 'Kitchen').locator('.board-header').click({ button: 'right' });
    await page.locator('.context-menu button', { hasText: 'Show as Pictures' }).click();
    await step(page, 'live card');
    await addCard(page, 'Sticky Note');
    await step(page, 'Find anything');
    await page.keyboard.press('Control+k');
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape'); // closes the search, not the guide
    await step(page, "That's the tour");
    await page.click('#guide-next');
    await page.locator('#guide').waitFor({ state: 'hidden' });
    await guideSaved(page);
    await reload();
    await page.waitForTimeout(400);
    assert.ok(await page.locator('#guide').isHidden());
    assert.equal(await db(DB => DB.settings.get('guide_seen')), 3);
    assert.deepEqual(errors, []);
  });

  test('after the update: offers the tour once and leaves out the basics', async (t) => {
    const { page, db, reload } = await open(t);
    await db(seed);
    await db(async (DB) => { await DB.settings.set('has_seen_onboarding', true); await DB.settings.set('guide_seen', null); });
    await reload();
    await step(page, 'Board Tab 3.0');
    await page.click('#guide-next');
    await step(page, 'Right-click a link');
    for (const title of ['pictures', 'live card', 'Find anything']) { await page.click('#guide-next'); await step(page, title); } // Skip
    await page.keyboard.press('Escape');
    await page.locator('#guide').waitFor({ state: 'hidden' });
    await guideSaved(page);
    assert.ok(await page.locator('.guide-ring').isHidden());
    await reload();
    await page.waitForTimeout(400);
    assert.ok(await page.locator('#guide').isHidden());
  });

  test('comes back with the ? button, the ? key and Ctrl+K, and skips what is not there', async (t) => {
    const { page } = await open(t);
    await page.click('#btn-guide');
    await step(page, 'Make a board');
    await page.click('#guide-next');
    await step(page, 'live card'); // no board, so nothing to point at for the steps between
    await page.click('#guide-close');
    await page.keyboard.press('?');
    await step(page, 'Make a board');
    await page.click('#guide-close');
    await command(page, 'guide');
    await step(page, 'Make a board');
    await page.click('#btn-guide'); // a second start does not leave two running
    assert.equal(await page.locator('#guide:visible').count(), 1);
  });
});

describe('13. updates from GitHub', { concurrency: 4 }, () => {
  const { createHash } = require('node:crypto');
  const APP = ['manifest.json', 'background', 'db', 'icons', 'modules', 'newtab', 'popup', 'sidepanel'];

  // A stand-in for GitHub: `main` has the files of this app, changed by `edit`
  const github = async (ctx, { version = '99.1', notes = 'Faster boards', edit = {}, status = 200 } = {}) => {
    const commit = createHash('sha1').update(version).digest('hex');
    const files = new Map();
    for (const name of APP) for (const entry of [name, ...(fs.statSync(path.join(EXT, name)).isDirectory() ? fs.readdirSync(path.join(EXT, name), { recursive: true }) : [])]) {
      const file = entry === name ? name : `${name}/${entry}`;
      if (fs.statSync(path.join(EXT, file)).isFile()) files.set(file, fs.readFileSync(path.join(EXT, file)));
    }
    files.set('manifest.json', Buffer.from(JSON.stringify({ ...JSON.parse(files.get('manifest.json')), version })));
    files.set('whats-new.txt', Buffer.from(notes));
    files.set('tests/not-needed.js', Buffer.from('1'));
    files.set('.github/x.yml', Buffer.from('1'));
    for (const [file, text] of Object.entries(edit)) files.set(file, Buffer.from(text));
    const hub = { looked: 0, downloaded: [], damage: new Set(), offline: new Set(), status };
    const headers = { 'access-control-allow-origin': '*' };
    await ctx.route('https://api.github.com/**', (r) => {
      const url = r.request().url();
      if (url.endsWith('/git/ref/heads/main')) {
        hub.looked++;
        return r.fulfill({ status: hub.status, headers, json: hub.status === 200 ? { object: { sha: commit } } : {} });
      }
      assert.ok(url.endsWith(`/git/trees/${commit}?recursive=1`), url);
      return r.fulfill({ headers, json: { tree: [{ path: 'modules', type: 'tree', sha: 'x' }, ...[...files].map(([file, data]) => ({
        path: file, type: 'blob', sha: createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex')
      }))] } });
    });
    await ctx.route('https://raw.githubusercontent.com/**', (r) => {
      const file = r.request().url().split(`/${commit}/`)[1]; // never from the branch itself, that can change halfway
      hub.downloaded.push(file);
      if (hub.offline.has(file)) return r.abort();
      return r.fulfill({ headers, body: hub.damage.has(file) ? 'half a fi' : files.get(file) });
    });
    return hub;
  };

  // A real folder of the disk as the picked one. Chrome's question "let it change files?" cannot be clicked here, so writing goes through Node.
  const pickFolder = async (page, dir) => {
    const writes = { fail: null };
    const at = (parts) => path.join(dir, ...parts);
    await page.exposeFunction('diskWrite', (parts, data) => {
      if (writes.fail === parts.join('/')) { writes.fail = null; throw new Error('The file is locked'); }
      fs.writeFileSync(at(parts), Buffer.from(data, 'base64'));
    });
    await page.exposeFunction('diskMake', (parts, isDir) => isDir ? fs.mkdirSync(at(parts), { recursive: true }) : fs.closeSync(fs.openSync(at(parts), 'a')));
    await page.exposeFunction('diskRemove', (parts) => fs.rmSync(at(parts)));
    await page.evaluate(() => {
      const partsOf = async (handle) => window.picked.resolve(handle);
      FileSystemHandle.prototype.requestPermission = async () => 'granted';
      for (const name of ['getDirectoryHandle', 'getFileHandle']) {
        const real = FileSystemDirectoryHandle.prototype[name];
        FileSystemDirectoryHandle.prototype[name] = async function (child, { create } = {}) {
          if (create) await diskMake([...await partsOf(this), child], name === 'getDirectoryHandle');
          return real.call(this, child);
        };
      }
      FileSystemDirectoryHandle.prototype.removeEntry = async function (child) { await diskRemove([...await partsOf(this), child]); };
      FileSystemFileHandle.prototype.createWritable = async function () {
        let data;
        return {
          write: async (part) => { data = new Uint8Array(await new Blob([part]).arrayBuffer()); },
          close: async () => diskWrite(await partsOf(this), btoa(Array.from(data, b => String.fromCharCode(b)).join('')))
        };
      };
      window.pickerOpened = 0;
      window.showDirectoryPicker = async () => { window.pickerOpened++; return window.picked; };
      window.addEventListener('dragover', (e) => { e.preventDefault(); e.stopImmediatePropagation(); }, true);
      window.addEventListener('drop', async (e) => {
        e.preventDefault(); e.stopImmediatePropagation();
        window.picked = await e.dataTransfer.items[0].getAsFileSystemHandle();
      }, true);
    });
    const cdp = await page.context().newCDPSession(page);
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.send('Input.dispatchDragEvent', { type, x: 600, y: 700, data: { items: [], files: [dir], dragOperationsMask: 1 } });
    }
    await page.waitForFunction(() => window.picked);
    return writes;
  };

  const box = (page) => page.locator('#update-box');
  const hint = (page, text) => page.locator('#review-hint', { hasText: text }).waitFor();
  const snapshot = (dir) => Object.fromEntries(fs.readdirSync(dir, { recursive: true }).filter(f => fs.statSync(path.join(dir, f)).isFile())
    .map(f => [f, createHash('sha1').update(fs.readFileSync(path.join(dir, f))).digest('hex')]));

  test('tells about a new version once a day, as plain text, and Later hides it', async (t) => {
    const { ctx, page, db, reload, errors } = await open(t);
    const hub = await github(ctx, { notes: '<img src=x onerror=alert(1)> Faster boards' });
    await reload();
    await box(page).getByText('Board Tab 99.1 is ready').waitFor();
    await box(page).getByText('<img src=x onerror=alert(1)> Faster boards').waitFor();
    await reload();
    await box(page).waitFor();
    assert.equal(hub.looked, 1);
    assert.deepEqual(await page.evaluate(() => chrome.notifications.getAll().then(Object.keys)), ['update']); // it does not matter who finds it
    await box(page).getByText('Later').click();
    await page.waitForFunction(() => import('/db/indexeddb.js').then(({ DB }) => DB.settings.get('update')).then(u => u.later_until)); // saved in the background
    await reload();
    await page.waitForTimeout(400);
    assert.ok(await box(page).isHidden());
    await db(DB => DB.settings.update('update', u => ({ ...u, checked_at: u.checked_at - 86_400_001, later_until: u.later_until - 86_400_001 })));
    await reload();
    await box(page).waitFor();
    assert.equal(hub.looked, 2);
    const dump = await db(DB => DB.dump());
    assert.ok(!JSON.stringify(dump).includes('Faster boards')); // belongs to this computer
    dump.settings.push({ key: 'update_folder', value: {} }); // a changed backup file cannot bring its own
    await db((DB, data) => DB.load(data), dump);
    assert.equal(await db(DB => DB.settings.get('update_folder')), null);
    assert.deepEqual(errors, []);
  });

  test('one notification for each new version, also when no Board Tab is open; a click shows the box', async (t) => {
    const { ctx, page, base, db } = await open(t);
    const [sw] = ctx.serviceWorkers();
    const release = (version) => sw.evaluate((version) => {
      self.looked = 0;
      self.realFetch ??= self.fetch; // Chrome needs it for the picture in the notification
      self.fetch = async (url, options) => {
        if (String(url).startsWith('chrome-extension:')) return self.realFetch(url, options);
        if (url.startsWith('https://raw.githubusercontent.com/')) return url.endsWith('manifest.json') ? Response.json({ version }) : new Response('Faster boards');
        self.looked++;
        if (!version) throw new TypeError('offline');
        return Response.json({ object: { sha: 'abc' } });
      };
    }, version);
    const ring = async () => { await sw.evaluate(() => chrome.alarms.onAlarm.dispatch({ name: 'update' })); await page.waitForTimeout(300); };
    const shown = () => sw.evaluate(() => chrome.notifications.getAll().then(Object.keys));
    const looked = () => sw.evaluate(() => self.looked);
    const daysAgo = () => db(DB => DB.settings.update('update', u => ({ ...u, checked_at: 1, later_until: Date.now() + 80_000_000 }))); // "Later" was pressed on the last one
    assert.equal((await sw.evaluate(() => chrome.alarms.get('update'))).periodInMinutes, 60);
    await page.evaluate(() => import('/modules/alarms.js').then(m => m.syncAlarms())); // tidies the other alarms
    assert.ok(await sw.evaluate(() => chrome.alarms.get('update')));
    await sw.evaluate(() => {
      self.sent = [];
      const create = chrome.notifications.create;
      chrome.notifications.create = (id, about) => { self.sent.push(`${about.title}. ${about.message}`); return create.call(chrome.notifications, id, about); };
    });

    await daysAgo();
    await page.goto('about:blank');
    await release(null);
    await ring();
    assert.equal(await looked(), 1);
    await ring(); // no internet the first time, so it tries again
    assert.equal(await looked(), 2);
    assert.deepEqual(await shown(), []);
    await release('99.1');
    await ring();
    assert.deepEqual(await shown(), ['update']);
    assert.deepEqual(await sw.evaluate(() => self.sent), ['Board Tab 99.1 is ready. Click to see what is new and update.']);
    await sw.evaluate(() => chrome.notifications.clear('update'));
    await ring();
    assert.deepEqual([await shown(), await looked()], [[], 1]); // told once, and asked GitHub once

    await page.goto(`${base}/newtab/index.html`);
    await daysAgo();
    await page.goto('about:blank');
    await release('99.2');
    await ring();
    assert.deepEqual(await shown(), ['update']);
    const [tab] = await Promise.all([ctx.waitForEvent('page'), sw.evaluate(() => chrome.notifications.onClicked.dispatch('update'))]);
    await box(tab).getByText('Board Tab 99.2 is ready').waitFor(); // although "Later" still runs
    assert.deepEqual(await shown(), []);
  });

  test('no box for the same, an older or a strange version, or no internet; Settings gives an answer', async (t) => {
    const { ctx, page, db, reload, errors } = await open(t);
    const now = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'))).version;
    const ask = async (answer) => {
      await page.evaluate(() => document.getElementById('btn-check-update').click());
      await page.locator('#toast', { hasText: answer }).waitFor();
      assert.ok(await box(page).isHidden());
    };
    await ask('Could not');
    for (const version of [now, '3.0.0', 'nightly', '99.1/../../../evil']) {
      await github(ctx, { version });
      await ask(`${now} is the newest`);
    }
    await github(ctx, { status: 403 });
    await ask('Could not');
    await db(DB => DB.settings.set('update', null));
    await reload();
    await page.waitForTimeout(400);
    assert.ok(await box(page).isHidden());
    await github(ctx, { version: '100.0.1' });
    await page.click('#btn-open-settings');
    await page.click('#btn-check-update');
    await box(page).getByText('100.0.1').waitFor();
    await box(page).getByText('Later').click(); // not covered by the settings
    assert.deepEqual(errors, []);
  });

  test('installs with one click: checked files, restart, same boards', async (t) => {
    const ext = extensionWith(t, {});
    const { ctx, page, base, db } = await open(t, { ext });
    const settings = await ctx.newPage();
    await settings.goto('chrome://extensions');
    await settings.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true })); // as on every computer with "Load unpacked"
    await db(seed);
    const hub = await github(ctx, { edit: { 'newtab/new/file.txt': 'new', 'modules/undo.js': fs.readFileSync(path.join(EXT, 'modules/undo.js')) + '\n// changed' } });
    await page.goto('chrome://newtab');
    await box(page).waitFor();
    const other = await ctx.newPage();
    await other.goto('chrome://newtab');
    await box(other).waitFor();
    await pickFolder(page, ext);
    hub.downloaded.length = 0; // looking needs two small files
    await box(page).getByText('Update now').click();
    await hint(page, 'folder');
    await page.click('#btn-review-apply');
    for (const tab of [page, other]) { // both come back as Board Tab
      await tab.waitForFunction(() => globalThis.chrome?.runtime?.getManifest?.().version === '99.1', null, { timeout: 15000 });
      await column(tab, 'Work').getByText('Alpha').waitFor();
    }
    await Promise.any([page, other].map(tab => tab.locator('#toast', { hasText: 'now version 99.1' }).waitFor())); // the first one back says it
    assert.deepEqual(hub.downloaded.sort(), ['manifest.json', 'modules/undo.js', 'newtab/new/file.txt', 'whats-new.txt']);
    assert.equal(fs.readFileSync(path.join(ext, 'newtab/new/file.txt'), 'utf8'), 'new');
    assert.ok(!fs.existsSync(path.join(ext, 'tests')) && !fs.existsSync(path.join(ext, '.github')));
    assert.deepEqual(fs.readdirSync(ext).filter(f => f.startsWith('update-check')), []);
    assert.ok(page.url().startsWith(base));
    assert.deepEqual(await page.evaluate(() => chrome.notifications.getAll().then(Object.keys)), []); // nothing left to tell
    assert.equal(await page.evaluate(() => import('/db/indexeddb.js').then(({ DB }) => DB.settings.get('update_folder')).then(h => h.kind)), 'directory');
    assert.ok(await box(page).isHidden());
  });

  test('a copy that Chrome does not run is refused and left alone; closing the picker is fine', async (t) => {
    const { ctx, page, reload } = await open(t);
    await github(ctx);
    await reload();
    const copy = extensionWith(t, {});
    const before = snapshot(copy);
    await pickFolder(page, copy);
    await page.evaluate(() => { window.right = window.showDirectoryPicker; window.showDirectoryPicker = async () => { throw new DOMException('The user aborted a request.', 'AbortError'); }; });
    await box(page).getByText('Update now').click();
    await page.click('#btn-review-apply');
    await hint(page, 'No folder');
    await page.evaluate(() => { window.showDirectoryPicker = window.right; });
    await page.click('#btn-review-apply');
    await hint(page, 'not the folder');
    assert.deepEqual(snapshot(copy), before);
    assert.ok(await page.locator('#btn-review-apply').isVisible());
  });

  test('nothing is replaced after a lost connection or a damaged file; a locked file brings the old ones back', async (t) => {
    const ext = extensionWith(t, {});
    const { ctx, page, reload } = await open(t, { ext });
    const edit = { 'db/indexeddb.js': 'changed', 'modules/undo.js': 'changed' };
    const hub = await github(ctx, { edit });
    await reload();
    const before = snapshot(ext);
    const writes = await pickFolder(page, ext);
    await box(page).getByText('Update now').click();
    const fails = async (text) => {
      await page.click('#btn-review-apply');
      await hint(page, text);
      assert.deepEqual(snapshot(ext), before);
    };
    hub.offline.add('modules/undo.js');
    await fails('Could not reach GitHub');
    hub.offline.clear();
    hub.damage.add('modules/undo.js');
    await fails('did not arrive');
    hub.damage.clear();
    writes.fail = 'modules/undo.js';
    await fails('The file is locked');
    hub.offline.add('modules/undo.js');
    await page.click('#btn-review-close');
    await box(page).getByText('Update now').click(); // the folder is known, so this one click is enough
    await hint(page, 'Could not reach GitHub');
    assert.equal(await page.evaluate(() => window.pickerOpened), 1); // asked for the folder once
  });
});
