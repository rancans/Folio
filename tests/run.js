// Folio browser tests (Chromium via Playwright). Run: node tests/run.js [filter]
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const { chromium, devices } = require('playwright');
const { createServer, ROOT } = require('./serve.js');
const fixtures = require('./fixtures.js');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
let BASE, browser, fx, swSuffix = '';

async function newPage() {
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  page.on('pageerror', e => console.log('    [pageerror]', e.message));
  page.on('console', m => { if (m.type() === 'error') console.log('    [console.error]', m.text()); });
  return { context, page };
}
// ready = the screen for the CURRENT hash has mounted (a click changes the hash before the router reacts)
const ready = page => page.waitForFunction(() => document.body.dataset.ready === '1' && document.body.dataset.readyHash === location.hash, null, { timeout: 20000 });

// ---------------------------------------------------------------- SW / offline
const IPHONE = devices['iPhone 15'];
async function appPage(extra = {}) {
  const context = await browser.newContext({ ...IPHONE, ...extra });
  const page = await context.newPage();
  page.on('pageerror', e => console.log('    [pageerror]', e.message));
  page.on('console', m => { if (m.type() === 'error') console.log('    [console.error]', m.text()); });
  return { context, page };
}
const gotoApp = async (page, hash = '#/library', qs = '') => { await page.goto(BASE + qs + hash); await ready(page); };
/** add files through the library's "+" input and wait until `count` tiles exist */
async function addFiles(page, files, count) {
  await page.setInputFiles('#add-input', files);
  await page.waitForFunction(n => document.querySelectorAll('.tile').length === n && document.querySelector('#import-progress').hidden, count, { timeout: 30000 });
}
// toasts queue (0.7.0): up to 3 waiting, ≥ 2.2 s each
const noToast = page => page.waitForFunction(() => !document.querySelector('.toast:not([hidden])'), null, { timeout: 12000 });
const tiles = page => page.$$eval('.tile', ts => ts.map(t => ({ label: t.getAttribute('aria-label'), meta: t.querySelector('.tile-meta').textContent, kind: t.dataset.kind, id: t.dataset.id, img: !!t.querySelector('img') })));

test('SW precache list covers every shipped file and version matches', async () => {
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  const listed = new Set([...sw.matchAll(/^\s+'([^']+)',$/gm)].map(m => m[1]));
  const shipped = [];
  const walk = d => {
    for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
      const rel = d ? `${d}/${e.name}` : e.name;
      // lab/ = phase-0 risk tests, online only (not precached)
      if (e.name.startsWith('.') || ['tests', 'node_modules', 'lab'].includes(rel)) continue;
      if (e.isDirectory()) walk(rel);
      else if (/\.(html|js|mjs|css|json|png|wasm|bcmap|pfb|ttf|icc)$/.test(e.name) && rel !== 'sw.js') shipped.push(rel);
    }
  };
  walk('');
  const missing = shipped.filter(f => !listed.has(f));
  assert.deepEqual(missing, [], 'files not precached: ' + missing.join(', '));
  for (const f of listed) if (f !== './') assert.ok(fs.existsSync(path.join(ROOT, f)), 'listed but missing: ' + f);
  const v1 = sw.match(/const VERSION = '([^']+)'/)[1];
  const v2 = fs.readFileSync(path.join(ROOT, 'js/version.js'), 'utf8').match(/VERSION = '([^']+)'/)[1];
  assert.equal(v1, v2);
  assert.equal(v1, '0.7.0');
});

test('offline: SW precaches the app; library, a stored book and the player load in airplane mode', async () => {
  const { context, page } = await appPage();
  await gotoApp(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload(); await ready(page);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 10000 });
  const cached = await page.evaluate(async () => (await (await caches.open((await caches.keys()).find(k => k.startsWith('folio-')))).keys()).length);
  assert.ok(cached >= 30, 'cached entries: ' + cached);
  await addFiles(page, [fx.epub], 1);
  await addFiles(page, [fx.a1, fx.a2], 2);
  await context.setOffline(true);
  await page.goto(BASE); await ready(page);
  assert.equal((await tiles(page)).length, 2, 'library from IndexedDB while offline');
  await page.click('.tile[data-kind="ebook"]'); await ready(page);
  await page.waitForFunction(() => window.folioEpub?.location?.cfi, null, { timeout: 15000 });
  await epubFrame(page, 'Nodaļa 1, rindkopa 1.');
  await page.goto(BASE + '#/library'); await ready(page);
  await page.click('.tile[data-kind="audiobook"]'); await ready(page);
  await page.click('#play');
  await page.waitForFunction(() => !window.folioAudio.audio.paused && window.folioAudio.audio.currentTime > 0.2, null, { timeout: 10000 });
  await page.goto(BASE + '#/settings'); await ready(page);
  assert.equal(await page.textContent('#version'), '0.7.0');
  await context.close();
});

test('update notice: a new service worker waits until "Pārlādēt" is tapped', async () => {
  const { context, page } = await appPage();
  await gotoApp(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload(); await ready(page);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 10000 });
  assert.ok(await page.isHidden('#update'));
  swSuffix = `\n// test build ${Date.now()}\n`; // the server now serves a byte-different sw.js
  try {
    await page.evaluate(() => window.folioSW.update());
    await page.waitForSelector('#update:not([hidden])', { timeout: 15000 });
    assert.equal((await page.textContent('#update span')).trim(), 'Pieejama jauna versija');
    await page.screenshot({ path: path.join(fixtures.DIR, 'update-notice.png') });
    const before = await page.evaluate(() => navigator.serviceWorker.controller.scriptURL);
    await Promise.all([page.waitForNavigation({ timeout: 15000 }), page.click('#update-reload')]);
    await ready(page);
    assert.ok(await page.isHidden('#update'), 'no notice after reloading into the new version');
    assert.ok(await page.evaluate(() => !!navigator.serviceWorker.controller), 'still controlled');
    void before;
  } finally { swSuffix = ''; }
  await context.close();
});

// ---------------------------------------------------------------- store (file bytes)
for (const be of ['opfs-writable', 'opfs-worker', 'idb']) {
  test(`store roundtrip 50 MB via ${be}`, async () => {
    const { context, page } = await newPage();
    await page.goto(BASE + `?backend=${be}#/settings`);
    await ready(page);
    const r = await page.evaluate(async () => {
      const store = await import('./js/store.js');
      const N = 50 * 1024 * 1024;
      const parts = [];
      for (let off = 0; off < N; off += 1 << 20) {
        const a = new Uint8Array(1 << 20);
        for (let i = 0; i < a.length; i += 4096) a[i] = (off / 4096 + i / 4096) & 255;
        a[1] = off >> 20;
        parts.push(a);
      }
      const src = new File(parts, 'big.bin', { type: 'application/octet-stream' });
      const digest = async b => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await b.arrayBuffer()))).join(',');
      const progress = [];
      const meta = await store.put('test-big', src, (w, t) => progress.push(w));
      const back = await store.getFile('test-big', meta.backend);
      const res = { backend: meta.backend, size: back.size, same: (await digest(src)) === (await digest(back)), progressCalls: progress.length, lastProgress: progress.at(-1) };
      await store.delete('test-big', meta.backend);
      let gone = false;
      try { await store.getFile('test-big', meta.backend); } catch { gone = true; }
      res.gone = gone;
      return res;
    });
    assert.equal(r.backend, be);
    assert.equal(r.size, 50 * 1024 * 1024);
    assert.ok(r.same, 'content digest mismatch');
    assert.equal(r.lastProgress, 50 * 1024 * 1024);
    if (be !== 'idb') assert.ok(r.progressCalls >= 5, 'chunked progress calls: ' + r.progressCalls);
    assert.ok(r.gone);
    await context.close();
  });
}

// ---------------------------------------------------------------- db.js
test('db.js: schema, sources/files/annotations/settings, progress + furthest, delete keeps notes', async () => {
  const { context, page } = await newPage();
  await page.goto(BASE + '#/settings'); await ready(page);
  const r = await page.evaluate(async () => {
    const db = await import('./js/db.js');
    const imp = await import('./js/import.js');
    const out = {};
    const conn = await db.openDB();
    out.name = conn.name; out.version = conn.version; out.stores = [...conn.objectStoreNames].sort();
    out.defaults = await db.settings.all();
    await db.settings.set('furthestThresholdSec', 90);
    out.threshold = await db.settings.get('furthestThresholdSec');
    let bad = null; try { await db.sources.add({ kind: 'nope', title: 'x' }); } catch (e) { bad = e.message; }
    out.bad = bad;
    const s = await db.sources.add({ kind: 'audiobook', title: 'Grāmata', author: 'A', chapters: [{ title: 'c1', file: 0, start: 0 }] });
    out.shape = Object.keys(s).sort();
    await db.files.put({ id: 'f-b', sourceId: s.id, order: 1, name: 'b.mp3', mime: 'audio/mpeg', size: 2, backend: 'idb' });
    await db.files.put({ id: 'f-a', sourceId: s.id, order: 0, name: 'a.mp3', mime: 'audio/mpeg', size: 1, backend: 'idb' });
    await db.blobs.set('f-a', new Blob(['x'])); await db.blobs.set('f-b', new Blob(['yy']));
    out.order = (await db.files.bySource(s.id)).map(f => f.name);
    await db.sources.setProgress(s.id, { pos: { file: 1, t: 30 }, fraction: 0.5 });
    await db.sources.setProgress(s.id, { pos: { file: 0, t: 3 }, fraction: 0.1 });
    const s2 = await db.sources.get(s.id);
    out.progress = s2.progress.fraction; out.furthest = s2.furthest;
    const eb = await db.sources.add({ kind: 'ebook', title: 'E0' });
    await db.sources.setProgress(eb.id, { pos: 'epubcfi(/6/4)', fraction: 0.5 });
    await db.sources.setProgress(eb.id, { pos: 'epubcfi(/6/2)', fraction: 0.2 });
    out.ebookFurthest = (await db.sources.get(eb.id)).furthest.fraction;
    await imp.deleteSource(eb.id, { keepNotes: false });
    await db.sources.touch(s.id);
    out.last = (await db.sources.lastOpened())?.id === s.id;
    const n1 = await db.annotations.add({ sourceId: s.id, pos: { file: 0, t: 1 }, comment: 'viens', tags: ['ideja'] });
    const n2 = await db.annotations.add({ sourceId: s.id, pos: { file: 0, t: 2 }, comment: 'divi' });
    await db.annotations.update(n1.id, { comment: 'viens!' });
    await db.annotations.remove(n2.id);
    out.notes = (await db.annotations.bySource(s.id)).map(n => n.comment);
    out.notesAll = (await db.annotations.bySource(s.id, { deleted: true })).length;
    // delete keeping notes -> tombstone hidden from the library, files gone
    await imp.deleteSource(s.id, { keepNotes: true });
    out.afterKeep = { listed: (await db.sources.all()).length, tomb: !!(await db.sources.get(s.id))?.removedAt, files: (await db.files.bySource(s.id)).length, blob: !!(await db.blobs.get('f-a')), notes: (await db.annotations.bySource(s.id)).length };
    // delete with notes -> everything gone
    const t = await db.sources.add({ kind: 'ebook', title: 'E' });
    await db.annotations.add({ sourceId: t.id, pos: 'epubcfi(/6/2!/4/2)', comment: 'x' });
    await imp.deleteSource(t.id, { keepNotes: false });
    out.afterAll = { src: !!(await db.sources.get(t.id)), notes: (await db.annotations.bySource(t.id, { deleted: true })).length };
    out.stats = await db.stats();
    return out;
  });
  assert.equal(r.name, 'folio-app');
  assert.equal(r.version, 1);
  assert.deepEqual(r.stores, ['annotations', 'blobs', 'files', 'settings', 'sources']);
  assert.equal(r.defaults.furthestThresholdSec, 60);
  assert.equal(r.threshold, 90);
  assert.match(r.bad, /bad kind/);
  for (const k of ['id', 'kind', 'title', 'author', 'coverBlob', 'fileIds', 'durationSec', 'chapters', 'progress', 'furthest', 'addedAt', 'lastOpenedAt', 'obsidianPath']) assert.ok(r.shape.includes(k), 'source field ' + k);
  assert.deepEqual(r.order, ['a.mp3', 'b.mp3']);
  assert.equal(r.progress, 0.1);
  assert.equal(r.furthest, null, 'audiobook furthest comes from the continuous-listening rule, not from progress');
  assert.equal(r.ebookFurthest, 0.5, 'ebook furthest = largest fraction');
  assert.ok(r.last);
  assert.deepEqual(r.notes, ['viens!']);
  assert.equal(r.notesAll, 2);
  assert.deepEqual(r.afterKeep, { listed: 0, tomb: true, files: 0, blob: false, notes: 1 });
  assert.deepEqual(r.afterAll, { src: false, notes: 0 });
  assert.equal(r.stats.schemaVersion, 1);
  await context.close();
});

test('import: ID3 and MP4 tag readers', async () => {
  const { context, page } = await newPage();
  await page.goto(BASE + '#/settings'); await ready(page);
  const handle = await page.evaluateHandle(() => { const i = document.createElement('input'); i.type = 'file'; i.multiple = true; i.id = 'tagtest'; document.body.append(i); return i; });
  await handle.asElement().setInputFiles([fx.b1, fx.b2, fx.m4b]);
  const r = await page.evaluate(async () => {
    const imp = await import('./js/import.js');
    const fs = [...document.getElementById('tagtest').files];
    const out = [];
    for (const f of fs) { const t = await imp.readAudioTags(f); out.push({ ...t, cover: t.cover ? [t.cover.type, t.cover.size] : null }); }
    return out;
  });
  assert.equal(r[0].title, 'Pirmā daļa'); assert.equal(r[0].album, 'Testa audiogrāmata'); assert.equal(r[0].artist, 'Jānis Lasītājs');
  assert.equal(r[0].cover[0], 'image/png'); assert.ok(r[0].cover[1] > 100);
  assert.equal(r[1].title, 'Otrā daļa'); assert.equal(r[1].cover, null);
  assert.equal(r[2].title, 'M4B nodaļa'); assert.equal(r[2].album, 'M4B grāmata'); assert.equal(r[2].artist, 'Līga Autore');
  assert.ok(Math.abs(r[2].durationSec - 3) < 0.2, 'mp4 duration ' + r[2].durationSec);
  await context.close();
});

// ---------------------------------------------------------------- library (iPhone 15)
test('library: empty state', async () => {
  const { context, page } = await appPage();
  await gotoApp(page);
  assert.equal((await page.textContent('.lib-head h1')).trim(), 'Bibliotēka');
  assert.ok(await page.isVisible('#empty'));
  assert.equal((await page.textContent('#empty h2')).trim(), 'Bibliotēka ir tukša');
  assert.ok(await page.isVisible('#empty-add'));
  assert.equal(await page.getAttribute('#add-btn', 'aria-label'), 'Pievienot failus');
  assert.equal(await page.getAttribute('a[href="#/settings"]', 'aria-label'), 'Iestatījumi un rezerves kopija');
  assert.ok(await page.isHidden('#mini-player'));
  assert.equal(await page.$('.segmented'), null, 'no filter while empty');
  await page.screenshot({ path: path.join(fixtures.DIR, 'library-empty.png') });
  await context.close();
});

test('library: add EPUB → title, author and cover from the book; tap opens the reader', async () => {
  const { context, page } = await appPage();
  await gotoApp(page);
  await addFiles(page, [fx.cover], 1);
  let t = await tiles(page);
  assert.equal(t[0].label, 'Vāka grāmata, Anna Bērziņa');
  assert.equal(t[0].meta, 'EPUB · jauna');
  assert.ok(t[0].img, 'cover image shown');
  const cover = await page.$eval('.tile img', img => ({ w: img.naturalWidth, h: img.naturalHeight, ok: img.complete }));
  assert.ok(cover.ok && cover.w === 300 && cover.h === 450, 'cover decoded ' + JSON.stringify(cover));
  // a book without a cover gets a colour tile with its title
  await addFiles(page, [fx.epub], 2);
  t = await tiles(page);
  const plain = t.find(x => x.label.startsWith('Testa grāmata'));
  assert.ok(plain && !plain.img);
  assert.equal(await page.textContent(`.tile[data-id="${plain.id}"] .cover span`), 'Testa grāmata');
  assert.match(await page.textContent('#count'), /Visi avoti · 2/);
  const persisted = await page.evaluate(async () => (await import('./js/db.js')).settings.get('persistAsked'));
  assert.equal(persisted, true, 'persist() asked on first add');
  await page.click(`.tile[data-id="${plain.id}"]`); await ready(page);
  await page.waitForFunction(() => window.folioEpub?.location?.cfi, null, { timeout: 15000 });
  assert.equal(await page.textContent('#title'), 'Testa grāmata');
  // reading progress shows up in the library and in "Turpināt"
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(1000);
  await showBar(page); // the page turn auto-hides the bar
  await page.click('.reader-bar .back'); await ready(page);
  assert.equal(await page.textContent('#continue .continue-title'), 'Testa grāmata');
  assert.match(await page.textContent(`.tile[data-id="${plain.id}"] .tile-meta`), /EPUB · \d+%/);
  await context.close();
});

test('library: 3 MP3 files become one audiobook (tags, cover, order), add progress is shown', async () => {
  const { context, page } = await appPage();
  await gotoApp(page);
  await page.evaluate(() => { window.folioTest = { slowImportMs: 700 }; });
  await page.setInputFiles('#add-input', [fx.b3, fx.b1, fx.b2]); // picked out of order
  await page.waitForFunction(() => /Pievieno 2\/3/.test(document.querySelector('#import-progress')?.textContent || ''), null, { timeout: 15000 });
  const prog = await page.textContent('#import-progress');
  assert.match(prog, /book-02\.mp3/);
  await page.screenshot({ path: path.join(fixtures.DIR, 'library-adding.png') });
  await page.waitForFunction(() => document.querySelectorAll('.tile').length === 1 && document.querySelector('#import-progress').hidden, null, { timeout: 20000 });
  const t = await tiles(page);
  assert.equal(t[0].label, 'Testa audiogrāmata, Jānis Lasītājs');
  assert.equal(t[0].kind, 'audiobook');
  assert.equal(t[0].meta, 'Audio · jauna');
  assert.ok(t[0].img, 'embedded cover art');
  const files = await page.evaluate(async id => (await (await import('./js/db.js')).files.bySource(id)).map(f => [f.name, f.title, Math.round(f.durationSec)]), t[0].id);
  assert.deepEqual(files, [['book-01.mp3', 'Pirmā daļa', 4], ['book-02.mp3', 'Otrā daļa', 4], ['book-03.mp3', 'Trešā daļa', 4]]);
  const src = await page.evaluate(async id => (await import('./js/db.js')).sources.get(id), t[0].id);
  assert.equal(Math.round(src.durationSec), 12);
  assert.deepEqual(src.chapters.map(c => [c.title, c.file, Math.round(c.abs)]), [['Pirmā daļa', 0, 0], ['Otrā daļa', 1, 4], ['Trešā daļa', 2, 8]]);
  // untagged files: title from the common file name prefix
  await addFiles(page, [fx.a1, fx.a2, fx.a3], 2);
  assert.ok((await tiles(page)).some(x => x.label === 'track'), 'untagged title from file names: ' + JSON.stringify(await tiles(page)));
  await context.close();
});

test('library: filter and search', async () => {
  const { context, page } = await appPage();
  await gotoApp(page);
  await addFiles(page, [fx.cover, fx.epub, fx.paged], 3);
  await addFiles(page, [fx.b1, fx.b2], 4);
  const labels = async () => (await tiles(page)).map(x => x.label.split(',')[0]).sort();
  assert.deepEqual(await labels(), ['Paged Book', 'Testa audiogrāmata', 'Testa grāmata', 'Vāka grāmata']);
  await page.click('[data-filter="audio"]');
  assert.deepEqual(await labels(), ['Testa audiogrāmata']);
  assert.match(await page.textContent('#count'), /Audio · 1/);
  assert.equal(await page.getAttribute('[data-filter="audio"]', 'aria-pressed'), 'true');
  await page.click('[data-filter="book"]');
  assert.deepEqual(await labels(), ['Paged Book', 'Testa grāmata', 'Vāka grāmata']);
  await page.click('[data-filter="video"]');
  assert.deepEqual(await labels(), []);
  assert.equal((await page.textContent('.none')).trim(), 'Nekas nav atrasts');
  await page.click('[data-filter="all"]');
  // search: title, author, without diacritics, case-insensitive
  await page.fill('#search', 'berzina');
  assert.deepEqual(await labels(), ['Vāka grāmata']);
  await page.fill('#search', 'TESTA');
  assert.deepEqual(await labels(), ['Testa audiogrāmata', 'Testa grāmata']);
  await page.click('[data-filter="book"]');
  assert.deepEqual(await labels(), ['Testa grāmata']);
  await page.fill('#search', '');
  await page.click('[data-filter="all"]');
  assert.equal((await tiles(page)).length, 4);
  await context.close();
});

test('library: long press → delete (notes kept unless chosen); persists after reload', async () => {
  const { context, page } = await appPage();
  await gotoApp(page);
  await addFiles(page, [fx.epub, fx.cover], 2);
  const t = await tiles(page);
  const book = t.find(x => x.label.startsWith('Testa grāmata')), other = t.find(x => x.label.startsWith('Vāka'));
  await page.evaluate(async id => (await import('./js/db.js')).annotations.add({ sourceId: id, pos: 'epubcfi(/6/2!/4/2)', comment: 'paliek' }), book.id);
  // survives closing the app (new page in the same browser profile)
  await page.close();
  const page2 = await context.newPage();
  await gotoApp(page2);
  assert.equal((await tiles(page2)).length, 2, 'library persisted');
  // long press
  const box = await page2.locator(`.tile[data-id="${book.id}"] .cover`).boundingBox();
  const cdp = await context.newCDPSession(page2);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 30, y: box.y + 40 }] });
  await page2.waitForTimeout(800);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page2.waitForSelector('#confirm-sheet.open');
  assert.equal(await page2.textContent('#confirm-sheet h3'), 'Dzēst “Testa grāmata”?');
  assert.ok(!(await page2.isChecked('#confirm-check')), 'notes are kept by default');
  assert.equal(page2.url().includes('#/book/'), false, 'long press does not open the book');
  await page2.click('#confirm-ok');
  await page2.waitForFunction(() => document.querySelectorAll('.tile').length === 1);
  let st = await page2.evaluate(async id => { const db = await import('./js/db.js'); return { src: await db.sources.get(id), notes: (await db.annotations.bySource(id)).length, files: (await db.files.bySource(id)).length }; }, book.id);
  assert.ok(st.src.removedAt, 'tombstone keeps the book name for its notes');
  assert.equal(st.notes, 1); assert.equal(st.files, 0);
  // right click / contextmenu → delete with notes; cancel first
  await page2.click(`.tile[data-id="${other.id}"]`, { button: 'right' });
  await page2.waitForSelector('#confirm-sheet.open');
  await page2.click('#confirm-cancel');
  await page2.waitForTimeout(300);
  assert.equal((await tiles(page2)).length, 1);
  await page2.click(`.tile[data-id="${other.id}"]`, { button: 'right' });
  await page2.waitForSelector('#confirm-sheet.open');
  await page2.click('#confirm-ok');
  await page2.waitForSelector('#empty');
  await page2.reload(); await ready(page2);
  assert.ok(await page2.isVisible('#empty'), 'deletion persisted');
  await context.close();
});

test('library: dark mode renders with the dark tokens', async () => {
  const { context, page } = await appPage({ colorScheme: 'dark' });
  await gotoApp(page);
  await addFiles(page, [fx.cover, fx.epub, fx.paged], 3);
  await addFiles(page, [fx.b1, fx.b2, fx.b3], 4);
  await page.click('.tile[data-kind="ebook"]'); await ready(page);
  await page.waitForFunction(() => window.folioEpub?.location?.cfi, null, { timeout: 15000 });
  await page.goto(BASE + '#/library'); await ready(page);
  const c = await page.evaluate(() => ({
    bg: getComputedStyle(document.body).backgroundColor, text: getComputedStyle(document.body).color,
    card: getComputedStyle(document.querySelector('#continue')).backgroundColor,
    add: getComputedStyle(document.querySelector('#add-btn')).backgroundColor,
    seg: getComputedStyle(document.querySelector('[data-filter="all"]')).backgroundColor,
  }));
  assert.deepEqual(c, { bg: 'rgb(0, 0, 0)', text: 'rgb(255, 255, 255)', card: 'rgb(28, 28, 30)', add: 'rgb(0, 112, 224)', seg: 'rgb(99, 99, 102)' }); // 0.5.0: the fill under white text is #0070E0 (contrast ≥ 4.5)
  await noToast(page); await page.screenshot({ path: path.join(fixtures.DIR, 'library-dark.png') });
  const { context: c2, page: p2 } = await appPage({ colorScheme: 'light' });
  await gotoApp(p2);
  assert.equal(await p2.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(242, 242, 247)');
  await addFiles(p2, [fx.cover, fx.epub, fx.paged], 3);
  await addFiles(p2, [fx.b1, fx.b2, fx.b3], 4);
  await p2.click('.tile[data-kind="audiobook"]'); await ready(p2);
  await p2.click('#play');
  await p2.waitForFunction(() => window.folioAudio.audio.currentTime > 0.5, null, { timeout: 10000 });
  await p2.click('#play');
  await p2.click('a[aria-label="Atpakaļ uz bibliotēku"]'); await ready(p2);
  await p2.waitForSelector('#mini-player:not([hidden])');
  await p2.waitForTimeout(300);
  await noToast(p2); await p2.screenshot({ path: path.join(fixtures.DIR, 'library-light.png') });
  await p2.goto(BASE + '#/settings'); await ready(p2); await p2.waitForTimeout(300);
  assert.match(await p2.textContent('#lib-size'), /2 avoti · 4 faili|4 avoti · 6 faili/);
  await noToast(p2); await p2.screenshot({ path: path.join(fixtures.DIR, 'settings.png') });
  await c2.close();
  await context.close();
});

test('settings: storage, persisted status, version, furthest threshold saved', async () => {
  const { context, page } = await appPage();
  await gotoApp(page, '#/settings');
  assert.match(await page.textContent('#usage'), /no/);
  assert.match(await page.textContent('#persisted'), /^(Jā|Nē|nav atbalstīta)$/);
  assert.equal(await page.textContent('#backend'), 'OPFS');
  assert.equal(await page.textContent('#version'), '0.7.0');
  assert.equal(await page.inputValue('#furthest'), '60');
  await page.fill('#furthest', '120');
  await page.press('#furthest', 'Enter');
  await page.locator('#furthest').blur();
  await page.waitForTimeout(300);
  await page.reload(); await ready(page);
  assert.equal(await page.inputValue('#furthest'), '120');
  await page.click('a[href="lab/index.html"]');
  await page.waitForSelector('text=Laboratorija (fāze 0)');
  await context.close();
});

// ---------------------------------------------------------------- player
test('player: play from the store, file → file transition, note, position restore, mini player', async () => {
  const { context, page } = await appPage();
  await gotoApp(page);
  await addFiles(page, [fx.a1, fx.a2, fx.a3], 1);
  await page.click('.tile[data-kind="audiobook"]'); await ready(page);
  assert.equal(await page.textContent('#chapter-of'), '1. nodaļa no 3');
  await page.click('#play');
  await page.waitForFunction(() => !window.folioAudio.audio.paused && window.folioAudio.audio.currentTime > 0.3, null, { timeout: 10000 });
  assert.match(await page.evaluate(() => window.folioAudio.audio.src), /^blob:/);
  // file 1 ends -> file 2 starts by itself
  await page.evaluate(() => { const a = window.folioAudio.audio; a.currentTime = a.duration - 0.3; });
  await page.waitForFunction(() => window.folioAudio.state.idx === 1 && !window.folioAudio.audio.paused && window.folioAudio.audio.currentTime > 0.2, null, { timeout: 10000 });
  assert.equal(await page.textContent('#chapter-of'), '2. nodaļa no 3');
  // note at the current time
  await page.evaluate(() => { window.folioAudio.audio.currentTime = 1.5; });
  await page.waitForTimeout(200);
  await page.click('#note');
  await page.waitForSelector('#note-sheet.open');
  assert.ok(await page.evaluate(() => window.folioAudio.audio.paused), 'note pauses playback');
  await page.fill('#note-text', 'Testa piezīme');
  await page.click('#note-save');
  await page.waitForFunction(() => document.querySelector('#ncount').textContent === '1');
  assert.equal(await page.$$eval('#markers i.mk-note', m => m.length), 1, 'note marker on the seek bar');
  await page.waitForFunction(() => !window.folioAudio.audio.paused, null, { timeout: 3000 }); // playback resumes after saving
  // speed
  await page.click('#rate');
  await page.waitForSelector('#speed-sheet.open');
  await page.click('#speed-dec'); // 1 → 0.95
  await page.click('#speed-chips [data-rate="1.25"]');
  await page.click('#speed-inc'); // 1.25 → 1.3
  await page.waitForFunction(() => document.querySelector('#rate-val').textContent === '1,3×');
  await page.click('#speed-sheet [data-close]');
  // pause at 2.0 s on file 2 → library shows the mini player → reload restores the position
  await page.evaluate(() => { const a = window.folioAudio.audio; a.pause(); a.currentTime = 2.0; });
  await page.waitForTimeout(500);
  await page.click('a[aria-label="Atpakaļ uz bibliotēku"]'); await ready(page);
  await page.waitForSelector('#mini-player:not([hidden])');
  assert.match(await page.textContent('#mini-player'), /track/);
  assert.match(await page.textContent('#mini-player .mini-sub'), /00:00:0[45] · 1,3×/);
  await page.click('#mini-player .mini-play');
  await page.waitForFunction(() => !window.folioAudio.audio.paused);
  await page.click('#mini-player .mini-play');
  await page.reload(); await ready(page);
  assert.ok(await page.isHidden('#mini-player'), 'nothing loaded after a cold start');
  await page.click('.tile[data-kind="audiobook"]'); await ready(page);
  await page.waitForFunction(() => window.folioAudio.audio.readyState >= 1);
  const restored = await page.evaluate(() => ({ idx: window.folioAudio.state.idx, t: window.folioAudio.audio.currentTime, rate: window.folioAudio.audio.playbackRate }));
  assert.equal(restored.idx, 1);
  assert.ok(Math.abs(restored.t - 2.0) < 0.4, 'restored time ' + restored.t);
  assert.equal(restored.rate, 1.3);
  // notes screen → tap note → player seeks there
  await page.click('#notes-link'); await ready(page);
  assert.match(await page.textContent('.page-head h1'), /Piezīmes · 1/);
  assert.match(await page.textContent('.note-card'), /00:00:0[45]/);
  assert.match(await page.textContent('.note-card'), /Testa piezīme/);
  await page.click('.note-card'); await ready(page);
  await page.waitForFunction(() => window.folioAudio.state.idx === 1 && Math.abs(window.folioAudio.audio.currentTime - 1.5) < 0.3, null, { timeout: 5000 });
  await page.screenshot({ path: path.join(fixtures.DIR, 'player.png') });
  await context.close();
});

// ---------------------------------------------------------------- phase 2: audio
/** open the library, add files, open the audiobook tile; `threshold` sets the furthest rule (s) first */
async function openAudiobook(files, { threshold = null, extra = {}, init = null } = {}) {
  const { context, page } = await appPage(extra);
  if (init) await context.addInitScript(init);
  await gotoApp(page);
  if (threshold != null) await page.evaluate(t => import('./js/db.js').then(db => db.settings.set('furthestThresholdSec', t)), threshold);
  await addFiles(page, files, 1);
  await page.click('.tile[data-kind="audiobook"]'); await ready(page);
  await page.waitForFunction(() => window.folioAudio.audio.readyState >= 1);
  return { context, page };
}
const absNow = page => page.evaluate(() => { const s = window.folioAudio.state, a = window.folioAudio.audio; return s.files.slice(0, s.idx).reduce((n, f) => n + f.durationSec, 0) + a.currentTime; });

test('furthest position rule (pure function, simulated timeline)', async () => {
  const { context, page } = await newPage();
  await page.goto(BASE + '#/settings'); await ready(page);
  const r = await page.evaluate(async () => {
    const F = await import('./js/furthest.js');
    // listen from `from` for `secs` seconds (1 s ticks, rate 1); returns the new furthest
    const listen = (st, from, secs, furthest) => {
      let run = F.reset(from, st.wall);
      for (let i = 1; i <= secs; i++) { st.wall += 1000; ({ run, furthest } = F.step(run, { abs: from + i, wall: st.wall, rate: 1, threshold: 60, furthest })); }
      return furthest;
    };
    const st = { wall: 0 }, out = {};
    out.after59 = listen(st, 0, 59, null);
    out.after61 = listen(st, 0, 61, null);
    // seek forward 2 h, listen 30 s: no update
    out.jump2h = listen(st, 7200, 30, out.after61);
    // seek back (to 10 s), listen 100 s: furthest unchanged (110 < 61? no: 110 > 61 → grows only by continuous listening)
    out.back = listen(st, 10, 30, out.after61);
    // continuous across a long stretch from the furthest point grows it
    out.longer = listen(st, 61, 120, out.after61);
    // an unannounced jump inside a run (e.g. missed seek) starts a new run
    let run = F.reset(0, 0), furthest = null;
    for (let i = 1; i <= 50; i++) ({ run, furthest } = F.step(run, { abs: i, wall: i * 1000, rate: 1, threshold: 60, furthest }));
    ({ run, furthest } = F.step(run, { abs: 3600, wall: 51000, rate: 1, threshold: 60, furthest }));
    for (let i = 1; i <= 20; i++) ({ run, furthest } = F.step(run, { abs: 3600 + i, wall: 51000 + i * 1000, rate: 1, threshold: 60, furthest }));
    out.missedSeek = furthest;
    // rate 2: 61 audio-seconds in ~31 wall seconds counts
    run = F.reset(0, 0); furthest = null;
    for (let i = 1; i <= 31; i++) ({ run, furthest } = F.step(run, { abs: i * 2, wall: i * 1000, rate: 2, threshold: 60, furthest }));
    out.rate2 = furthest;
    // going backwards never lowers it
    out.neverLower = F.step(F.reset(100, 0), { abs: 99, wall: 1000, threshold: 0, furthest: 500 }).furthest;
    out.show = [F.showJump(100, 106), F.showJump(101.5, 106), F.showJump(0, null)];
    return out;
  });
  assert.equal(r.after59, null, 'continuous 59 s → no update');
  assert.equal(r.after61, 61, 'continuous 61 s → update');
  assert.equal(r.jump2h, 61, 'seek forward 2 h then 30 s → no update');
  assert.equal(r.back, 61, 'seek back → unchanged');
  assert.equal(r.longer, 181);
  assert.equal(r.missedSeek, null, 'a jump inside a run resets it');
  assert.equal(r.rate2, 62);
  assert.equal(r.neverLower, 500);
  assert.deepEqual(r.show, [true, false, false], 'button hidden within 5 s of the furthest point');
  await context.close();
});

test('player: furthest position — marker + "Uz tālāko vietu", skips do not move it, persisted', async () => {
  const { context, page } = await openAudiobook([fx.b1, fx.b2, fx.b3], { threshold: 2 });
  await page.click('#play');
  // 6.5 s of continuous listening across the file 1 → 2 boundary
  await page.waitForFunction(() => { const s = window.folioAudio.state; return s.idx === 1 && window.folioAudio.audio.currentTime > 2.5; }, null, { timeout: 15000 });
  const f1 = await page.evaluate(() => window.folioAudio.state.furthestAbs);
  assert.ok(f1 > 6 && f1 < 7.5, 'furthest follows continuous listening across files: ' + f1);
  assert.ok(await page.isVisible('#mk-furthest'), 'green marker');
  assert.ok(await page.isHidden('#furthest-btn'), 'no button while at the furthest point');
  // skip ahead (+30 s clamps to the end region; use an explicit seek) and listen < threshold
  await page.evaluate(() => window.folioAudio.audio.pause());
  await page.evaluate(async () => (await import('./js/audio-engine.js')).seekAbs(9));
  await page.waitForTimeout(300);
  await page.click('#play');
  await page.waitForTimeout(1300);
  await page.click('#play');
  const f2 = await page.evaluate(() => window.folioAudio.state.furthestAbs);
  assert.ok(Math.abs(f2 - f1) < 0.01, `skipping ahead does not move the furthest point (${f1} → ${f2})`);
  // seek back to the beginning
  await page.evaluate(async () => (await import('./js/audio-engine.js')).seekAbs(0));
  await page.waitForSelector('#furthest-btn:not([hidden])');
  assert.match(await page.textContent('#furthest-btn'), new RegExp(`Uz tālāko vietu · 00:00:0${Math.floor(f1)}`));
  assert.equal(await page.evaluate(() => window.folioAudio.state.furthestAbs), f2, 'seek back keeps it');
  await page.screenshot({ path: path.join(fixtures.DIR, 'player-furthest.png') });
  await page.click('#furthest-btn');
  await page.waitForFunction(f => { const s = window.folioAudio.state, a = window.folioAudio.audio; return s.idx === 1 && Math.abs(s.files[0].durationSec + a.currentTime - f) < 0.3; }, f1, { timeout: 5000 })
    .catch(() => {});
  assert.ok(Math.abs((await absNow(page)) - f1) < 0.3, 'jumped to the furthest point');
  assert.ok(await page.isHidden('#furthest-btn'));
  const stored = await page.evaluate(async () => { const s = await (await import('./js/db.js')).sources.get(window.folioAudio.state.source.id); return s.furthest; });
  assert.ok(Math.abs(stored.absSec - f1) < 0.01 && stored.pos.file === 1 && Math.abs(stored.pos.t - (f1 - 4)) < 0.2 && stored.updatedAt, 'stored ' + JSON.stringify(stored));
  // survives a reload
  await page.reload(); await ready(page);
  await page.waitForFunction(() => window.folioAudio.state.furthestAbs != null);
  assert.ok(Math.abs(await page.evaluate(() => window.folioAudio.state.furthestAbs) - f1) < 0.01);
  await context.close();
});

test('m4b chapters: Nero chpl + QuickTime text track parsed (moov at the end), header and prev/next by chapter, chapter sheet', async () => {
  const { context, page } = await appPage();
  await gotoApp(page);
  const r = await page.evaluate(async () => {
    const imp = await import('./js/import.js');
    const get = async u => new File([await (await fetch(u)).blob()], u.split('/').pop());
    const out = {};
    for (const n of ['chapters-both.m4b', 'chapters-qt.m4b']) {
      const t = await imp.readAudioTags(await get('tests/.fixtures/' + n));
      out[n] = { src: t.chapterSources, ch: t.chapters.map(c => [c.title, Math.round(c.start * 10) / 10]), title: t.title, artist: t.artist, dur: Math.round(t.durationSec) };
    }
    return out;
  });
  const want = [['Ievads', 0], ['Otrā nodaļa', 4], ['Beigas', 8]];
  assert.deepEqual(r['chapters-both.m4b'].src, { chpl: 3, qt: 3 }, 'ffmpeg wrote both chapter forms');
  assert.deepEqual(r['chapters-both.m4b'].ch, want);
  assert.deepEqual(r['chapters-qt.m4b'].src, { chpl: 0, qt: 3 }, 'text-track only file');
  assert.deepEqual(r['chapters-qt.m4b'].ch, want);
  assert.equal(r['chapters-qt.m4b'].dur, 12);
  // a chpl-only parse straight from the atom
  await addFiles(page, [fx.chQt], 1);
  await page.click('.tile[data-kind="audiobook"]'); await ready(page);
  assert.equal(await page.textContent('#chapter-of'), '1. nodaļa no 3');
  assert.equal(await page.textContent('#pt-chapter'), 'Ievads');
  assert.equal(await page.textContent('#chapters-n'), '3 nodaļas');
  assert.match(await page.textContent('#chapter-left'), /nodaļā −00:0[34]/);
  await page.click('#next');
  await page.waitForFunction(() => document.querySelector('#chapter-of').textContent === '2. nodaļa no 3');
  assert.ok(Math.abs((await absNow(page)) - 4) < 0.3);
  assert.equal(await page.textContent('#pt-chapter'), 'Otrā nodaļa');
  await page.click('#next');
  await page.waitForFunction(() => document.querySelector('#chapter-of').textContent === '3. nodaļa no 3');
  await page.click('#prev'); // < 3 s into chapter 3 → chapter 2
  await page.waitForFunction(() => document.querySelector('#chapter-of').textContent === '2. nodaļa no 3');
  await page.evaluate(async () => (await import('./js/audio-engine.js')).seekAbs(7.5));
  await page.waitForTimeout(300);
  await page.click('#prev'); // 3.5 s into chapter 2 → its start
  await page.waitForFunction(() => Math.abs(window.folioAudio.audio.currentTime - 4) < 0.3);
  // chapter sheet
  await page.click('#chapters');
  await page.waitForSelector('#ch-sheet.open'); await page.waitForTimeout(300);
  const items = await page.$$eval('#ch-list li', l => l.map(li => [li.querySelector('.grow').textContent, li.querySelector('.muted').textContent, li.classList.contains('current')]));
  assert.deepEqual(items, [['Ievads', '00:00:00', false], ['Otrā nodaļa', '00:00:04', true], ['Beigas', '00:00:08', false]]);
  await page.screenshot({ path: path.join(fixtures.DIR, 'player-chapters.png') });
  await page.click('#ch-list li >> text=Beigas');
  await page.waitForFunction(() => document.querySelector('#chapter-of').textContent === '3. nodaļa no 3');
  assert.ok(!(await page.$eval('#ch-sheet', e => e.classList.contains('open'))));
  // the stored source has the chapters with absolute starts
  const ch = await page.evaluate(async () => (await (await import('./js/db.js')).sources.get(window.folioAudio.state.source.id)).chapters);
  assert.deepEqual(ch.map(c => [c.title, c.file, c.t, c.abs].map(x => typeof x === 'number' ? Math.round(x) : x)), [['Ievads', 0, 0, 0], ['Otrā nodaļa', 0, 4, 4], ['Beigas', 0, 8, 8]]);
  await context.close();
});

test('player: speed sheet (0.8–2.5, 0.05 steps, chips) remembered per book', async () => {
  const { context, page } = await appPage();
  await gotoApp(page);
  await addFiles(page, [fx.chQt], 1);
  await addFiles(page, [fx.b1, fx.b2], 2);
  const open = async label => { await page.goto(BASE + '#/library'); await ready(page); await page.click(`.tile[aria-label^="${label}"]`); await ready(page); await page.waitForFunction(l => window.folioAudio.state.source?.title === l && window.folioAudio.audio.readyState >= 1, label); };
  await open('Nodaļu grāmata');
  await page.click('#rate'); await page.waitForSelector('#speed-sheet.open'); await page.waitForTimeout(300);
  assert.equal(await page.textContent('#speed-value'), '1×');
  assert.deepEqual(await page.$eval('#speed-range', i => [i.min, i.max, i.step]), ['0.8', '2.5', '0.05']);
  assert.deepEqual(await page.$$eval('#speed-chips .chip', c => c.map(x => x.textContent)), ['1×', '1,25×', '1,5×', '1,75×', '2×']);
  await page.click('#speed-chips [data-rate="1.5"]');
  await page.waitForFunction(() => window.folioAudio.audio.playbackRate === 1.5);
  assert.equal(await page.getAttribute('#speed-chips [data-rate="1.5"]', 'aria-pressed'), 'true');
  await page.click('#speed-inc'); await page.click('#speed-inc');
  await page.waitForFunction(() => document.querySelector('#speed-value').textContent === '1,6×');
  await page.$eval('#speed-range', i => { i.value = '2.5'; i.dispatchEvent(new Event('input')); });
  await page.click('#speed-inc');
  assert.equal(await page.evaluate(() => window.folioAudio.audio.playbackRate), 2.5, 'max 2.5');
  await page.$eval('#speed-range', i => { i.value = '0.8'; i.dispatchEvent(new Event('input')); });
  await page.click('#speed-dec');
  assert.equal(await page.evaluate(() => window.folioAudio.audio.playbackRate), 0.8, 'min 0.8');
  await page.click('#speed-chips [data-rate="1.75"]');
  await page.screenshot({ path: path.join(fixtures.DIR, 'player-speed.png') });
  await page.click('#speed-sheet [data-close]');
  assert.equal(await page.textContent('#rate-val'), '1,75×');
  await open('Testa audiogrāmata');
  await page.click('#rate'); await page.waitForSelector('#speed-sheet.open');
  await page.click('#speed-chips [data-rate="1.25"]');
  await page.click('#speed-sheet [data-close]');
  await page.reload(); await ready(page);
  await open('Nodaļu grāmata');
  assert.equal(await page.evaluate(() => window.folioAudio.audio.playbackRate), 1.75, 'book A keeps 1.75');
  await open('Testa audiogrāmata');
  assert.equal(await page.evaluate(() => window.folioAudio.audio.playbackRate), 1.25, 'book B keeps 1.25');
  await context.close();
});

test('player: sleep timer sheet — minutes, end of chapter, fade, pause does not cancel', async () => {
  const { context, page } = await openAudiobook([fx.chQt]);
  await page.click('#sleep'); await page.waitForSelector('#sleep-sheet.open'); await page.waitForTimeout(300);
  assert.deepEqual(await page.$$eval('#sleep-list [data-sleep]', b => b.map(x => x.textContent.trim())), ['Izslēgts', '15 min', '30 min', '45 min', '60 min', 'Līdz nodaļas beigām']);
  await page.click('[data-sleep="30"]');
  assert.equal(await page.textContent('#sleep-val'), '30 min');
  await page.click('#play'); await page.waitForTimeout(300); await page.click('#play');
  assert.equal(await page.evaluate(() => window.folioAudio.state.sleep?.minutes), 30, 'manual pause keeps the timer');
  // time runs out: fades during the last 10 s, then pauses and switches off
  await page.evaluate(() => { window.folioAudio.state.sleep.until = Date.now() + 5000; });
  await page.click('#play');
  await page.waitForFunction(() => window.folioAudio.audio.volume < 0.6, null, { timeout: 4000 });
  await page.waitForFunction(() => window.folioAudio.audio.paused && !window.folioAudio.state.sleep, null, { timeout: 8000 });
  assert.equal(await page.evaluate(() => window.folioAudio.audio.volume), 1, 'volume restored');
  assert.equal(await page.textContent('#sleep-val'), 'Izslēgts');
  // end of chapter: start at 2 s in chapter 1 → stops at 4 s
  await page.evaluate(async () => (await import('./js/audio-engine.js')).seekAbs(2));
  await page.click('#sleep'); await page.waitForSelector('#sleep-sheet.open'); await page.waitForTimeout(300);
  await page.click('[data-sleep="chapter"]');
  assert.equal(await page.textContent('#sleep-val'), 'Nodaļas beigas');
  await page.click('#play');
  await page.waitForFunction(() => window.folioAudio.audio.paused, null, { timeout: 6000 });
  const t = await absNow(page);
  assert.ok(t > 3.6 && t < 4.3, 'stopped at the chapter end: ' + t);
  // cancel via the sheet
  await page.click('#sleep'); await page.waitForSelector('#sleep-sheet.open'); await page.waitForTimeout(300);
  await page.click('[data-sleep="15"]');
  await page.click('#sleep'); await page.waitForSelector('#sleep-sheet.open'); await page.waitForTimeout(300);
  assert.equal(await page.getAttribute('[data-sleep="15"]', 'aria-pressed'), 'true');
  await page.click('[data-sleep="0"]');
  assert.equal(await page.evaluate(() => window.folioAudio.state.sleep), null);
  await context.close();
});

test('player: note sheet — pauses, −10 s, preview last 10 s, tags (+ custom), N key, cancel resumes', async () => {
  const { context, page } = await openAudiobook([fx.b1, fx.b2, fx.b3]);
  await page.evaluate(async () => (await import('./js/audio-engine.js')).seekAbs(10.5));
  await page.click('#play');
  await page.waitForFunction(() => window.folioAudio.audio.currentTime > 2.8, null, { timeout: 5000 }); // ≈ 11 s in the book
  await page.keyboard.press('n');
  await page.waitForSelector('#note-sheet.open'); await page.waitForTimeout(300);
  assert.ok(await page.evaluate(() => window.folioAudio.audio.paused), 'pauses');
  const captured = await absNow(page);
  assert.equal(await page.textContent('#note-time'), `00:00:${String(Math.floor(captured)).padStart(2, '0')}`);
  assert.match(await page.textContent('#note-where'), /3\. nodaļa · atskaņošana apturēta/);
  assert.match(await page.textContent('.dictation'), /Ierunā ar tastatūras mikrofonu, saprot latviski/);
  assert.deepEqual(await page.$$eval('#note-tags .chip', c => c.map(x => x.textContent)), ['#ideja', '#citāts', '#darbam', '+ cita']);
  // −10 s
  await page.click('#note-minus10');
  assert.equal(await page.textContent('#note-time'), `00:00:0${Math.floor(captured - 10)}`);
  await page.click('#note-minus10');
  assert.equal(await page.textContent('#note-time'), '00:00:00', 'not below 0');
  // back to the captured time for the preview: cancel and reopen
  await page.click('#note-cancel');
  await page.waitForFunction(() => !window.folioAudio.audio.paused, null, { timeout: 3000 });
  await page.waitForTimeout(400);
  await page.click('#note');
  await page.waitForSelector('#note-sheet.open'); await page.waitForTimeout(300);
  const cap2 = await absNow(page);
  // preview: plays the 10 s before, stops at the captured point
  await page.evaluate(() => { window.__t0 = performance.now(); });
  await page.click('#note-preview');
  await page.waitForFunction(() => !window.folioAudio.audio.paused);
  const startAt = await absNow(page);
  assert.ok(Math.abs(startAt - (cap2 - 10)) < 0.6, `preview starts 10 s earlier (${startAt} vs ${cap2})`);
  assert.match(await page.textContent('#note-where'), /klausās pēdējās 10 s/);
  await page.evaluate(() => { window.folioAudio.audio.playbackRate = 2.5; }); // speed the test up
  await page.waitForFunction(() => window.folioAudio.audio.paused, null, { timeout: 10000 });
  assert.ok(Math.abs((await absNow(page)) - cap2) < 0.5, 'preview stops at the captured point');
  await page.evaluate(() => { window.folioAudio.audio.playbackRate = 1; });
  // tags: select one, add a custom one
  await page.click('[data-tag="ideja"]');
  await page.click('#note-tags .tag-add');
  await page.fill('#note-tags .tag-input', '#mans tags');
  await page.press('#note-tags .tag-input', 'Enter');
  await page.waitForSelector('[data-tag="mans-tags"][aria-pressed="true"]');
  await page.fill('#note-text', 'Sistēma 2 nogurst');
  await page.screenshot({ path: path.join(fixtures.DIR, 'player-note.png') });
  await page.click('#note-save');
  await page.waitForFunction(() => document.querySelector('#ncount').textContent === '1');
  const n = await page.evaluate(async () => (await (await import('./js/db.js')).annotations.bySource(window.folioAudio.state.source.id))[0]);
  assert.equal(n.comment, 'Sistēma 2 nogurst');
  assert.deepEqual(n.tags, ['ideja', 'mans-tags']);
  assert.equal(n.pos.file, 2); assert.ok(Math.abs(n.pos.t + 8 - cap2) < 0.3, 'position = captured point ' + JSON.stringify(n.pos));
  assert.equal(n.chapter, 'Trešā daļa');
  // the custom tag is offered next time
  await page.keyboard.press('N');
  await page.waitForSelector('#note-sheet.open');
  assert.ok(await page.isVisible('[data-tag="mans-tags"]'));
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#note-sheet').classList.contains('open'));
  // notes screen shows the tags
  await page.click('#notes-link'); await ready(page);
  assert.match(await page.textContent('.note-tags'), /#ideja.*#mans-tags/);
  await context.close();
});

test('audio: Media Session (chapter-aware prev/next, −15/+30, whole-book position, cover art), 2 s rewind after a long pause', async () => {
  const init = () => {
    window.__ms = { handlers: {}, pos: [] };
    const ms = navigator.mediaSession;
    const orig = ms.setActionHandler.bind(ms), origPos = ms.setPositionState?.bind(ms);
    ms.setActionHandler = (a, h) => { window.__ms.handlers[a] = h; return orig(a, h); };
    ms.setPositionState = p => { window.__ms.pos.push(p); return origPos?.(p); };
  };
  const { context, page } = await openAudiobook([fx.b1, fx.b2, fx.b3], { init });
  const h = await page.evaluate(() => Object.keys(window.__ms.handlers).sort());
  for (const a of ['nexttrack', 'pause', 'play', 'previoustrack', 'seekbackward', 'seekforward', 'seekto']) assert.ok(h.includes(a), 'handler ' + a);
  const call = (a, d = {}) => page.evaluate(([a, d]) => window.__ms.handlers[a](d), [a, d]);
  await call('nexttrack');
  await page.waitForFunction(() => window.folioAudio.state.idx === 1);
  await call('seekforward');            // +30 clamps to the end of the book (12 s)
  await page.waitForTimeout(300);
  assert.ok((await absNow(page)) > 11.5);
  await call('seekto', { seekTime: 5 }); // absolute over the whole book → file 2, 1 s
  await page.waitForFunction(() => window.folioAudio.state.idx === 1 && Math.abs(window.folioAudio.audio.currentTime - 1) < 0.2);
  await call('seekbackward');            // −15 → 0
  await page.waitForFunction(() => window.folioAudio.state.idx === 0 && window.folioAudio.audio.currentTime < 0.2);
  await call('nexttrack'); await page.waitForFunction(() => window.folioAudio.state.idx === 1);
  await page.waitForTimeout(300);
  const p = await page.evaluate(() => window.__ms.pos.at(-1));
  assert.ok(Math.abs(p.duration - 12) < 0.3 && Math.abs(p.position - 4) < 0.3, 'position state over the whole book ' + JSON.stringify(p));
  await call('previoustrack');           // < 3 s into chapter 2 → chapter 1
  await page.waitForFunction(() => window.folioAudio.state.idx === 0);
  const meta = await page.evaluate(() => ({ t: navigator.mediaSession.metadata.title, al: navigator.mediaSession.metadata.album, ar: navigator.mediaSession.metadata.artist, art: navigator.mediaSession.metadata.artwork[0]?.src.slice(0, 22) }));
  assert.deepEqual(meta, { t: 'Pirmā daļa', al: 'Testa audiogrāmata', ar: 'Jānis Lasītājs', art: 'data:image/png;base64,' });
  // resume after > 1 min pause rewinds 2 s; a short pause does not
  await page.evaluate(async () => (await import('./js/audio-engine.js')).seekAbs(3));
  await page.waitForTimeout(300);
  await page.evaluate(() => { window.folioAudio.state.pausedAt = Date.now() - 5000; });
  await page.click('#play'); await page.waitForTimeout(100); await page.click('#play');
  await page.waitForFunction(() => window.folioAudio.audio.paused);
  await page.waitForTimeout(200); // let the async 'pause' event set pausedAt before we backdate it
  assert.ok((await absNow(page)) >= 2.95, 'short pause: no rewind');
  const before = await absNow(page);
  await page.evaluate(() => { window.folioAudio.state.pausedAt = Date.now() - 61000; });
  await page.click('#play');
  await page.waitForTimeout(50);
  const after = await absNow(page);
  assert.ok(after < before - 1.7 && after > before - 2.3, `rewound 2 s (${before} → ${after})`);
  // position saved on pause / visibilitychange
  await page.click('#play');
  await page.waitForTimeout(300);
  const saved = await page.evaluate(async () => (await (await import('./js/db.js')).sources.get(window.folioAudio.state.source.id)).progress);
  assert.ok(Math.abs(saved.pos.t - Number(await page.evaluate(() => window.folioAudio.audio.currentTime))) < 0.3);
  assert.equal(saved.reason, 'pause');
  await context.close();
});

// ---------------------------------------------------------------- epub
// the reader bar hides itself after the first page turn; open it with its grabber before using its buttons
const showBar = async page => { if (await page.getAttribute('body', 'data-chrome') === 'hidden') { await page.click('#grabber'); await page.waitForTimeout(300); } };
// the "Aa" sheet (size, theme, spacing, margins, page scans)
const openAa = async page => { await showBar(page); await page.click('#aa-btn'); await page.waitForSelector('#aa-sheet.open'); await page.waitForTimeout(300); };
const closeAa = async page => { await page.click('#aa-close'); await page.waitForFunction(() => !document.querySelector('#aa-sheet').classList.contains('open')); };

async function epubFrame(page, text) {
  for (let i = 0; i < 100; i++) {
    for (const f of page.frames()) {
      if (f === page.mainFrame()) continue;
      try { if (await f.evaluate(t => document.body?.textContent.includes(t), text)) return f; } catch {}
    }
    await page.waitForTimeout(100);
  }
  throw new Error('frame with text not found: ' + text);
}

for (const engine of ['foliate']) {
  test(`epub (${engine}): render, page turn, selection -> note with CFI, highlight, restore, jump`, async () => {
    const { context, page } = await newPage();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE); await ready(page);
    await addFiles(page, [fx.epub], 1);
    await page.click('.tile'); await ready(page);
    await page.waitForFunction(() => window.folioEpub?.location?.cfi, null, { timeout: 15000 });
    assert.equal(await page.textContent('#title'), 'Testa grāmata');
    let frame = await epubFrame(page, 'Nodaļa 1, rindkopa 1.');

    // programmatic selection of the first sentence of paragraph 2
    const selRect = await frame.evaluate(() => {
      const p = document.getElementById('c1p2').firstChild;
      const r = document.createRange();
      r.setStart(p, 0); r.setEnd(p, 'Nodaļa 1, rindkopa 2.'.length);
      const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      const b = r.getBoundingClientRect();
      const fb = frameElement.getBoundingClientRect();
      return { bottom: b.bottom + fb.top };
    });
    await page.waitForSelector('#sel-pill', { state: 'visible', timeout: 5000 });
    const btn = await page.$eval('#sel-pill', el => el.getBoundingClientRect().top);
    assert.ok(btn > selRect.bottom, `button (${btn}) must be below selection (${selRect.bottom})`);
    await page.click('#sel-note');
    await page.waitForSelector('#book-note-sheet.open');
    assert.equal(await page.textContent('#bn-quote'), 'Nodaļa 1, rindkopa 2.');
    await page.fill('#bn-text', `komentārs ${engine}`);
    await page.click('#bn-save');
    await page.waitForFunction(() => document.querySelector('#ncount')?.textContent === '1');
    const note = await page.evaluate(async () => (await (await import('./js/db.js')).annotations.bySource(window.folioEpub.bookId))[0]);
    note.cfi = note.pos;
    assert.match(note.cfi, /^epubcfi\(.+\)$/);
    assert.equal(note.quote, 'Nodaļa 1, rindkopa 2.');
    assert.equal(note.comment, `komentārs ${engine}`);
    assert.equal(note.chapter, 'Pirmā nodaļa');
    console.log(`    ${engine} CFI: ${note.cfi}`);

    // the CFI resolves back to the same text
    const resolved = await page.evaluate(async cfi => {
      const v = window.folioEpub.engine.view; const { index, anchor } = v.resolveCFI(cfi);
      const doc = await v.book.sections[index].createDocument(); return anchor(doc).toString();
    }, note.cfi);
    assert.equal(resolved, 'Nodaļa 1, rindkopa 2.');

    // page turns: arrow key and right-edge tap
    const loc0 = await page.evaluate(() => window.folioEpub.location.cfi);
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(c => window.folioEpub.location.cfi !== c, loc0, { timeout: 5000 });
    // foliate emits 'relocate' slightly before it accepts the next navigation; a human never taps that fast
    await page.waitForTimeout(300);
    const loc1 = await page.evaluate(() => window.folioEpub.location.cfi);
    await page.mouse.click(370, 500); // right edge, inside the iframe
    await page.waitForFunction(c => window.folioEpub.location.cfi !== c, loc1, { timeout: 5000 });
    await page.waitForTimeout(300);
    const loc2 = await page.evaluate(() => window.folioEpub.location.cfi);
    await page.mouse.click(20, 500); // left edge
    await page.waitForFunction(c => window.folioEpub.location.cfi !== c, loc2, { timeout: 5000 });
    await page.waitForTimeout(300);
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(c => window.folioEpub.location.cfi !== c, loc1, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(600); // location save is debounced
    const before = await page.evaluate(() => window.folioEpub.location.cfi);

    // font size
    await openAa(page); await page.click('#font-inc'); await closeAa(page);
    await page.waitForFunction(() => window.folioEpub.prefs.font === 110, null, { timeout: 3000 });
    await page.waitForTimeout(300);

    // reload: position + note restored (font size changed after "before" was recorded, so the page may shift slightly)
    await page.reload();
    await ready(page);
    await page.waitForFunction(() => window.folioEpub?.location?.cfi);
    const after = await page.evaluate(() => window.folioEpub.location.cfi);
    assert.notEqual(after, loc0, 'should not be back at start after reload');
    assert.equal(await page.evaluate(() => window.folioEpub.notes.length), 1);
    assert.equal(await page.evaluate(() => window.folioEpub.prefs.font), 110);
    console.log(`    ${engine} location before/after reload: ${before} | ${after}`);

    // jump via the notes screen
    await showBar(page); await page.click('#notes-link'); await ready(page);
    assert.match(await page.textContent('.note-card'), /komentārs/);
    await page.click('.note-card'); await ready(page);
    await page.waitForFunction(c => window.folioEpub?.location?.cfi && window.folioEpub.location.cfi !== c, after, { timeout: 5000 });
    frame = await epubFrame(page, 'Nodaļa 1, rindkopa 2.');
    const visible = await frame.evaluate(() => {
      const el = document.getElementById('c1p2');
      const b = el.getBoundingClientRect();
      const fb = frameElement.getBoundingClientRect();
      const x = b.left + fb.left;
      return x >= -5 && x < parent.innerWidth;
    });
    assert.ok(visible, 'paragraph with note is on screen after jump');
    await context.close();
  });
}


// ---------------------------------------------------------------- iPhone viewport + touch
async function openOnIphone(engine, book) {
  const { context, page } = await openIn(engine, book);
  return { context, page };
}
const cfiNow = page => page.evaluate(() => window.folioEpub.location.cfi);
async function expectTurn(page, before, what) {
  await page.waitForFunction(c => window.folioEpub.location.cfi !== c, before, { timeout: 4000 })
    .catch(() => { throw new Error(`${what}: page did not turn (cfi still ${before})`); });
  await page.waitForTimeout(400);
  return cfiNow(page);
}
async function swipe(page, cdp, x0, x1, y) {
  const steps = 8;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y }] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + (x1 - x0) * i / steps, y }] });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

for (const engine of ['foliate']) {
  test(`iPhone touch (${engine}): tap edges and swipe turn pages; tap with selection does not`, async () => {
    const { context, page } = await openOnIphone(engine, fx.epub);
    const vw = IPHONE.viewport.width, y = Math.round(IPHONE.viewport.height * 0.6);
    const cdp = await context.newCDPSession(page);

    let c = await cfiNow(page);
    await page.touchscreen.tap(vw - 20, y);                 // right edge zone
    c = await expectTurn(page, c, 'tap right edge');
    await page.touchscreen.tap(vw - 20, y);
    c = await expectTurn(page, c, 'tap right edge (2)');
    await page.touchscreen.tap(20, y);                      // left edge zone
    c = await expectTurn(page, c, 'tap left edge');
    await swipe(page, cdp, vw * 0.8, vw * 0.2, y);          // swipe left -> next page
    c = await expectTurn(page, c, 'swipe left');
    await swipe(page, cdp, vw * 0.2, vw * 0.8, y);          // swipe right -> previous page
    c = await expectTurn(page, c, 'swipe right');

    // centre tap does nothing
    await page.touchscreen.tap(vw / 2, y);
    await page.waitForTimeout(600);
    assert.equal(await cfiNow(page), c, 'centre tap must not turn');

    // a tap while text is selected (dismissing the selection) must not turn the page
    const frame = await epubFrame(page, 'Nodaļa 1, rindkopa 1.');
    await frame.evaluate(() => {
      const el = [...document.querySelectorAll('p')].find(p => { const r = p.getBoundingClientRect(); return r.left + frameElement.getBoundingClientRect().left >= 0 && r.left + frameElement.getBoundingClientRect().left < parent.innerWidth; });
      const t = el.firstChild, r = document.createRange();
      r.setStart(t, 0); r.setEnd(t, 10);
      getSelection().removeAllRanges(); getSelection().addRange(r);
    });
    await page.waitForSelector('#sel-pill', { state: 'visible' });
    await page.touchscreen.tap(vw - 20, y);
    await page.waitForTimeout(700);
    assert.equal(await cfiNow(page), c, 'tap with an active selection must not turn');
    await context.close();
  });

  test(`iPhone (${engine}): Gutenberg-style book, large illustration fits the reader box`, async () => {
    const { context, page } = await openOnIphone(engine, fx.gutenberg);
    const frame = await epubFrame(page, 'Paragraph 1.');
    assert.equal(await frame.evaluate(() => document.documentElement.getAttribute('data-book-script')), null, 'scripts inside the book must not run');
    // go to the page with the image
    await page.evaluate(async () => {
      for (let i = 0; i < 10; i++) {
        const ok = [...document.querySelectorAll('iframe')].length; if (!ok) break;
        await new Promise(r => setTimeout(r, 50));
      }
    });
    const box = await page.$eval('#viewer', el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, w: r.width, h: r.height }; });
    assert.ok(box.h > 400 && box.w > 300, 'reader box has a definite size: ' + JSON.stringify(box));
    let info;
    for (let i = 0; i < 8; i++) {
      info = await frame.evaluate(() => {
        const img = document.querySelector('#plate img');
        const r = img.getBoundingClientRect(), f = frameElement.getBoundingClientRect();
        const cs = getComputedStyle(img);
        return { left: r.left + f.left, right: r.right + f.left, top: r.top + f.top, bottom: r.bottom + f.top, w: r.width, h: r.height,
          natural: img.naturalWidth / img.naturalHeight, fit: cs.objectFit, complete: img.complete && img.naturalWidth > 0 };
      });
      if (info.left >= box.left - 1 && info.right <= box.right + 1) break;
      await page.evaluate(() => window.folioEpub.engine.next());
      await page.waitForTimeout(500);
    }
    await page.screenshot({ path: path.join(fixtures.DIR, `iphone-${engine}-image.png`) });
    assert.ok(info.complete, 'image loaded');
    assert.ok(info.left >= box.left - 1 && info.right <= box.right + 1, 'image horizontally inside reader: ' + JSON.stringify(info));
    assert.ok(info.top >= box.top - 1 && info.bottom <= box.bottom + 1, 'image vertically inside reader: ' + JSON.stringify({ info, box }));
    assert.ok(info.h > 100, 'image not collapsed');
    const boxAspect = info.w / info.h;
    assert.ok(Math.abs(boxAspect - info.natural) < 0.05 || info.fit === 'contain', `image not distorted (box ${boxAspect.toFixed(3)} vs ${info.natural.toFixed(3)}, fit ${info.fit})`);
    console.log(`    ${engine} image box ${Math.round(info.w)}x${Math.round(info.h)} in reader ${Math.round(box.w)}x${Math.round(box.h)}, object-fit ${info.fit}`);
    await context.close();
  });
}


// ---------------------------------------------------------------- 0.0.3: Calibre-style book, dark mode, OCR CSS, scans
async function openIn(engine, book, extra = {}) {
  const context = await browser.newContext({ ...IPHONE, ...extra });
  const page = await context.newPage();
  page.on('pageerror', e => console.log('    [pageerror]', e.message));
  const csp = [];
  page.on('console', m => { if (/Content Security Policy|Refused to/.test(m.text())) csp.push(m.text()); });
  await page.goto(BASE); await ready(page);
  await addFiles(page, [book], 1);
  await page.click('.tile'); await ready(page);
  await page.waitForFunction(() => window.folioEpub?.location?.cfi, null, { timeout: 20000 });
  await page.waitForTimeout(500);
  return { context, page, csp };
}
const bookFrames = page => page.frames().filter(f => f !== page.mainFrame());

for (const engine of ['foliate']) {
  test(`calibre-style book (${engine}, dark mode): SVG cover renders and fits, readable text, paging`, async () => {
    const { context, page, csp } = await openIn(engine, fx.calibre, { colorScheme: 'dark' });
    const viewer = await page.$eval('#viewer', el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, bg: getComputedStyle(el).backgroundColor }; });
    assert.equal(viewer.bg, 'rgb(255, 255, 255)', 'reader box matches the (light) book background');
    let cover = null;
    for (const f of bookFrames(page)) {
      cover = await f.evaluate(async () => {
        const im = document.querySelector('svg image');
        if (!im) return null;
        const href = im.getAttribute('xlink:href') || im.getAttribute('href');
        const blob = await (await fetch(href)).blob();
        const bmp = await createImageBitmap(blob).catch(() => null);
        const r = document.querySelector('svg').getBoundingClientRect(), fr = frameElement.getBoundingClientRect();
        return { type: blob.type, w: bmp?.width, top: r.top + fr.top, bottom: r.bottom + fr.top, h: r.height };
      }).catch(() => null);
      if (cover) break;
    }
    assert.ok(cover, 'cover svg found');
    assert.equal(cover.type, 'image/jpeg', 'cover <image> points at the JPEG (epub.js used to substitute a CSS blob)');
    assert.equal(cover.w, 600);
    assert.ok(cover.h > 200, 'cover has height');
    assert.ok(cover.top >= viewer.top - 1 && cover.bottom <= viewer.bottom + 1, `cover fits the reader (${JSON.stringify(cover)} vs ${JSON.stringify(viewer)})`);
    await page.screenshot({ path: path.join(fixtures.DIR, `calibre-${engine}-cover.png`) });

    const cdp = await context.newCDPSession(page);
    const vw = IPHONE.viewport.width, y = 450;
    let c = await cfiNow(page);
    await page.touchscreen.tap(vw - 15, y);
    c = await expectTurn(page, c, 'cover -> chapter 1 (tap)');
    assert.match(await page.evaluate(() => window.folioEpub.location.chapter), /Chapter 1/);
    for (let i = 0; i < 4; i++) {
      if (i % 2) await swipe(page, cdp, vw * 0.8, vw * 0.2, y); else await page.touchscreen.tap(vw - 15, y);
      c = await expectTurn(page, c, `chapter 1 onward #${i + 1}`);
    }

    // text is dark on light (dark-mode white-on-white regression)
    let colors = null;
    for (const f of bookFrames(page)) {
      colors = await f.evaluate(() => {
        const p = document.querySelector('p.calibre2'); if (!p) return null;
        const bg = getComputedStyle(document.documentElement).backgroundColor, bodyBg = getComputedStyle(document.body).backgroundColor;
        return { color: getComputedStyle(p).color, bg, bodyBg, scheme: getComputedStyle(document.documentElement).colorScheme };
      }).catch(() => null);
      if (colors) break;
    }
    assert.ok(colors, 'chapter text found');
    const lum = c => { const [r, g, b] = c.match(/\d+/g).map(Number); return (r + g + b) / 3; };
    assert.ok(lum(colors.color) < 100, 'text is dark: ' + JSON.stringify(colors));
    for (const bg of [colors.bg, colors.bodyBg]) assert.ok(/rgba\(0, 0, 0, 0\)/.test(bg) || lum(bg) > 200, 'background light or transparent over white: ' + JSON.stringify(colors));
    await page.screenshot({ path: path.join(fixtures.DIR, `calibre-${engine}-chapter.png`) });
    assert.deepEqual(csp, [], 'no CSP violations');
    await context.close();
  });

  test(`book CSS is honoured (${engine}): OCR layer hidden in reflowable and fixed-layout books`, async () => {
    let { context, page } = await openIn(engine, fx.reflowOcr);
    let st = null;
    for (const f of bookFrames(page)) {
      st = await f.evaluate(() => {
        const g = id => document.getElementById(id); if (!g('n1')) return null;
        const cs = id => getComputedStyle(g(id));
        return { n1: cs('n1').display, v1: cs('v1').visibility, a1: [cs('a1').position, cs('a1').opacity], c1: cs('c1').color, vis: cs('vis').color, img: g('wide').naturalWidth };
      }).catch(() => null);
      if (st) break;
    }
    assert.deepEqual(st && { n1: st.n1, v1: st.v1, a1: st.a1, c1: st.c1 }, { n1: 'none', v1: 'hidden', a1: ['absolute', '0'], c1: 'rgba(0, 0, 0, 0)' });
    assert.equal(st.img, 400, 'images load');
    await context.close();

    ({ context, page } = await openIn(engine, fx.fxlOcr));
    assert.ok(await page.evaluate(() => window.folioEpub.engine.view.isFixedLayout), 'foliate uses its fixed-layout renderer');
    st = null;
    for (const f of bookFrames(page)) {
      st = await f.evaluate(() => {
        const t1 = document.getElementById('t1'), t2 = document.getElementById('t2'), img = document.querySelector('img.page');
        if (!t1) return null;
        return { t1: [getComputedStyle(t1).position, getComputedStyle(t1).color], t2: [getComputedStyle(t2).position, getComputedStyle(t2).opacity], img: img.naturalWidth };
      }).catch(() => null);
      if (st) break;
    }
    assert.deepEqual(st, { t1: ['absolute', 'rgba(0, 0, 0, 0)'], t2: ['absolute', '0'], img: 600 });
    await page.screenshot({ path: path.join(fixtures.DIR, `fxl-${engine}.png`) });
    await context.close();
  });
}

test('foliate: "hide page scans" toggle hides only page-like "Picture #N" images', async () => {
  const { context, page } = await openIn('foliate', fx.reflowOcr);
  await openAa(page);
  assert.ok(await page.isVisible('#hide-scans'));
  assert.equal(await page.isChecked('#hide-scans'), false);
  await closeAa(page);
  const frame = () => bookFrames(page).find(f => !f.isDetached());
  const disp = () => frame().evaluate(() => ({ page: getComputedStyle(document.querySelector('.pageimg')).display, wide: getComputedStyle(document.getElementById('wide')).display }));
  assert.deepEqual(await disp(), { page: 'block', wide: 'inline' });
  await openAa(page); await page.click('#hide-scans'); await closeAa(page);
  await page.waitForTimeout(300);
  assert.deepEqual(await disp(), { page: 'none', wide: 'inline' });
  await page.reload(); await ready(page); await page.waitForTimeout(800);
  await page.waitForFunction(() => window.folioEpub?.location?.cfi);
  assert.deepEqual(await disp(), { page: 'none', wide: 'inline' }, 'setting persists');
  await openAa(page); assert.equal(await page.isChecked('#hide-scans'), true); await page.click('#hide-scans'); await closeAa(page);
  await page.waitForTimeout(300);
  assert.deepEqual(await disp(), { page: 'block', wide: 'inline' });
  await context.close();
});


// ---------------------------------------------------------------- 0.0.4: contents sheet, page / place jumps
const openContents = async page => { await showBar(page); await page.click('#toc-btn'); await page.waitForSelector('#toc-sheet.open'); await page.waitForTimeout(300); };

test('contents sheet: nested chapter list, current chapter highlighted, tap jumps to chapter 2', async () => {
  const { context, page } = await openIn('foliate', fx.paged);
  await openContents(page);
  const items = await page.$$eval('#toc-list li', lis => lis.map(li => ({ t: li.textContent.trim(), pad: parseInt(li.style.paddingLeft), cur: li.classList.contains('current') })));
  assert.deepEqual(items.map(i => i.t), ['Part One: Beginnings', 'Second Chapter', 'Third Chapter']);
  assert.ok(items[1].pad > items[0].pad, 'nested item is indented');
  assert.ok(items[0].cur && !items[1].cur, 'current chapter highlighted');
  assert.ok(await page.isHidden('#goto-fraction'), 'book with a page list shows the page input, not the slider');
  await page.screenshot({ path: path.join(fixtures.DIR, 'toc-sheet.png') });
  const tocBox = await page.$eval('#toc-list', el => ({ oy: getComputedStyle(el).overflowY, ch: el.clientHeight, sheetH: el.closest('.sheet').clientHeight, vh: innerHeight }));
  assert.equal(tocBox.oy, 'auto', 'toc list scrolls on its own');
  assert.ok(tocBox.sheetH <= tocBox.vh * 0.81 + 1 && tocBox.ch > 0 && tocBox.ch < tocBox.sheetH, 'toc list has a bounded height inside a fixed-height sheet ' + JSON.stringify(tocBox));
  await page.click('#toc-list li >> text=Second Chapter');
  await page.waitForFunction(() => window.folioEpub.location.chapter === 'Second Chapter', null, { timeout: 5000 });
  assert.ok(!(await page.$eval('#toc-sheet', el => el.classList.contains('open'))), 'sheet closes');
  assert.equal(await page.evaluate(() => window.folioEpub.location.page), '13', 'chapter 2 starts at print page 13');
  await openContents(page);
  assert.equal(await page.$eval('#toc-list li.current', li => li.textContent.trim()), 'Second Chapter');
  await context.close();
});

test('contents sheet: jump to print page via page-list; status shows chapter, pages left and %', async () => {
  const { context, page } = await openIn('foliate', fx.paged);
  assert.match(await page.getAttribute('#status', 'title'), /lpp\. 1(–2)? no 36/); // print pages on this screen
  // chapter 1 ("Part One" with nested "Second Chapter") runs to print page 24: Third Chapter starts at 25
  const s0 = await page.textContent('#status');
  assert.match(s0, /^1\. nodaļa · \d+ lpp\. līdz beigām$/);
  const pe0 = await page.evaluate(() => window.folioEpub.location.pageEnd);
  assert.equal(+s0.match(/· (\d+) lpp/)[1], (await page.evaluate(() => window.folioEpub.location.pagesLeft)));
  assert.match(await page.textContent('#status-pct'), /^\d+%$/);
  console.log(`    status at start: "${s0}" (page ${pe0})`);
  await openContents(page);
  assert.equal((await page.textContent('#page-of')).trim(), 'no 36');
  await page.fill('#page-input', '27');
  await page.click('#page-go');
  await page.waitForFunction(() => window.folioEpub.pageOnScreen('27'), null, { timeout: 5000 });
  assert.match(await page.getAttribute('#status', 'title'), /lpp\. 2[67](–2[78])? no 36 · Third Chapter/);
  const s1 = await page.textContent('#status'), pe1 = await page.evaluate(() => window.folioEpub.location.pageEnd);
  assert.equal(s1, `2. nodaļa · ${36 - pe1} lpp. līdz beigām`, 'last chapter ends at the last print page');
  const w = await page.$eval('#rs-fill', e => parseFloat(e.style.width));
  assert.ok(w > 50 && w <= 100, 'progress bar ' + w);
  const frame = bookFrames(page).at(-1);
  const pos = await frame.evaluate(() => { const el = document.getElementById('pg27-0'); const r = el.getBoundingClientRect(), f = frameElement.getBoundingClientRect(); return { x: r.left + f.left, fl: f.left, rl: r.left, w: parent.innerWidth }; });
  assert.ok(pos.x >= -2 && pos.x < pos.w, 'print page 27 text is on screen');
  await page.waitForTimeout(400); // let the sheet and the bar finish sliding away
  await page.screenshot({ path: path.join(fixtures.DIR, 'after-page-jump.png') });
  // unknown page -> message, no jump
  await openContents(page);
  await page.fill('#page-input', '999');
  await page.click('#page-go');
  await page.waitForTimeout(300);
  assert.ok(await page.evaluate(() => window.folioEpub.pageOnScreen('27')), 'still on page 27');
  await context.close();
});

test('contents sheet: book without page-list gets a place slider (fraction jump)', async () => {
  const { context, page } = await openIn('foliate', fx.epub);
  await openContents(page);
  assert.ok(await page.isHidden('#goto-page'));
  assert.ok(await page.isVisible('#goto-fraction'));
  assert.equal(await page.$$eval('#toc-list li', l => l.length), 2);
  await page.$eval('#fraction-input', el => { el.value = '75'; el.dispatchEvent(new Event('input')); });
  assert.equal(await page.textContent('#fraction-label'), '75%');
  await page.click('#fraction-go');
  await page.waitForFunction(() => window.folioEpub.location.fraction > 0.6, null, { timeout: 5000 });
  const f = await page.evaluate(() => window.folioEpub.location.fraction);
  assert.ok(f > 0.65 && f < 0.85, 'fraction after jump ' + f);
  assert.equal(await page.evaluate(() => window.folioEpub.location.chapter), 'Otrā nodaļa');
  await context.close();
});

// The owner's real book: local-only, never committed. Skipped when absent.
const REAL_BOOK = process.env.FOLIO_REAL_EPUB || '/tmp/claude-0/-home-user/cea04d09-0eec-571a-a7e4-178eb640e75c/scratchpad/ignition/ignition.epub';
// ---------------------------------------------------------------- 0.0.4: reader bar = pull-down drawer with a grabber
async function vdrag(page, cdp, x, y0, y1, { steps = 8, stepMs = 16 } = {}) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 + (y1 - y0) * i / steps }] });
    await page.waitForTimeout(stepMs);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(350); // 200 ms snap animation
}
const barState = page => page.getAttribute('body', 'data-chrome');

test('reader bar (iPhone): grabber drawer — top-zone swipe opens, mid-book swipe does not, swipe up closes; auto-hide; centre tap does not toggle', async () => {
  const { context, page } = await openIn('foliate', fx.paged);
  const cdp = await context.newCDPSession(page);
  const vw = IPHONE.viewport.width, cx = Math.round(vw / 2), y = 450;
  const g = page.locator('#grabber');
  assert.equal(await barState(page), 'shown', 'starts visible');
  assert.equal(await g.getAttribute('aria-label'), 'Izvēlne');
  assert.equal(await page.$eval('#grabber', el => el.tagName), 'BUTTON');
  assert.equal(await g.getAttribute('aria-expanded'), 'true');

  // centre tap: no toggle, no turn
  let c = await cfiNow(page);
  await page.touchscreen.tap(cx, y);
  await page.waitForTimeout(500);
  assert.equal(await barState(page), 'shown', 'centre tap must NOT hide the bar');
  assert.equal(await cfiNow(page), c);

  // first page turn hides it
  await page.touchscreen.tap(vw - 20, y);
  c = await expectTurn(page, c, 'tap right edge');
  assert.equal(await barState(page), 'hidden', 'auto-hides after the first page turn');
  assert.equal(await g.getAttribute('aria-expanded'), 'false');
  const zone = await g.boundingBox();
  assert.ok(zone.y >= -1 && zone.y < 4 && zone.height >= 40, `grabber zone at the top when hidden: ${JSON.stringify(zone)}`);
  const pill = await page.locator('#grabber .pill').boundingBox();
  assert.ok(Math.abs(pill.width - 36) < 1 && Math.abs(pill.height - 5) < 1 && Math.abs(pill.x + pill.width / 2 - vw / 2) < 2, 'centred 36x5 pill');
  await page.screenshot({ path: path.join(fixtures.DIR, 'bar-hidden.png') });

  // centre tap while hidden: still nothing
  await page.touchscreen.tap(cx, y);
  await page.waitForTimeout(500);
  assert.equal(await barState(page), 'hidden', 'centre tap must NOT show the bar');

  // vertical swipe down over the middle of the book: nothing
  await vdrag(page, cdp, cx, 250, 450);
  assert.equal(await barState(page), 'hidden', 'swipe down mid-book must not open the bar');
  assert.equal(await cfiNow(page), c, 'and must not turn the page');

  // short slow pull from the top zone (< 40% of the travel): snaps back closed
  await vdrag(page, cdp, cx, 15, 45, { steps: 6, stepMs: 60 });
  assert.equal(await barState(page), 'hidden', 'short slow pull snaps back');

  // the drawer follows the finger while pulling
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx, y: 15 }] });
  for (let i = 1; i <= 5; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx, y: 15 + i * 5 }] }); await page.waitForTimeout(30); }
  const mid = await page.locator('#chrome').boundingBox();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(350);
  assert.ok(mid.y + mid.height > 15 && mid.y < -10, `drawer partly pulled down while dragging: ${JSON.stringify(mid)}`);

  // swipe down starting in the top zone: opens
  await vdrag(page, cdp, cx, 15, 220);
  assert.equal(await barState(page), 'shown', 'swipe down in the top zone opens the bar');
  assert.equal(await cfiNow(page), c, 'without turning the page');
  assert.equal((await page.locator('#chrome').boundingBox()).y, 0);
  await page.screenshot({ path: path.join(fixtures.DIR, 'bar-open.png') });

  // swipe up on the open menu: closes
  await vdrag(page, cdp, 150, 40, -60); // on the (0.3.0, shorter) bar itself
  assert.equal(await barState(page), 'hidden', 'swipe up on the menu closes it');

  // tapping the grabber toggles (explicit control)
  await page.touchscreen.tap(cx, 20);
  await page.waitForTimeout(350);
  assert.equal(await barState(page), 'shown', 'tap on grabber opens');
  // swipe up on the grabber (now hanging below the menu) closes
  const gb = await g.boundingBox();
  await vdrag(page, cdp, cx, gb.y + 20, gb.y - 120);
  assert.equal(await barState(page), 'hidden', 'swipe up on the grabber closes');

  // horizontal page swipes still turn pages and leave the bar alone
  await swipe(page, cdp, vw * 0.8, vw * 0.2, y);
  c = await expectTurn(page, c, 'swipe left with bar hidden');
  assert.equal(await barState(page), 'hidden');
  await vdrag(page, cdp, cx, 15, 220);
  await swipe(page, cdp, vw * 0.8, vw * 0.2, y);
  c = await expectTurn(page, c, 'swipe left with bar shown');
  assert.equal(await barState(page), 'shown', 'later page turns do not hide the bar again');

  // sheets open with the bar hidden: the note sheet (selection) and Saturs (via the grabber)
  const gb2 = await g.boundingBox();
  await page.touchscreen.tap(cx, gb2.y + 15); await page.waitForTimeout(350);
  assert.equal(await barState(page), 'hidden', 'tap on grabber below the open menu closes it');
  const frame = bookFrames(page).at(-1);
  await frame.evaluate(() => {
    const fl = frameElement.getBoundingClientRect().left;
    const el = [...document.querySelectorAll('p')].find(p => { const r = p.getBoundingClientRect(); return r.left + fl >= 0 && r.left + fl < parent.innerWidth && r.top > 120; });
    const t = el.firstChild, r = document.createRange(); r.setStart(t, 0); r.setEnd(t, 10);
    getSelection().removeAllRanges(); getSelection().addRange(r);
  });
  await page.waitForSelector('#sel-pill', { state: 'visible' });
  await page.click('#sel-note');
  await page.waitForSelector('#book-note-sheet.open');
  assert.equal(await barState(page), 'hidden');
  await page.click('#bn-cancel');
  await frame.evaluate(() => getSelection().removeAllRanges());
  await page.waitForTimeout(400);
  await openContents(page);
  assert.ok(await page.isVisible('#toc-list li'), 'Saturs sheet opens');
  await context.close();
});

// ---------------------------------------------------------------- 0.3.0: reader redesign (Reader.dc.html)
const frameEval = (page, fn, arg) => bookFrames(page).find(f => !f.isDetached()).evaluate(fn, arg);
const bgOf = (page, sel) => page.$eval(sel, el => getComputedStyle(el).backgroundColor);

test('reader: "Aa" sheet — size, theme Gaiša/Sēpija/Tumša, line spacing, margins; per book (theme global)', async () => {
  const { context, page } = await openIn('foliate', fx.prose);
  await noToast(page);
  await page.screenshot({ path: path.join(fixtures.DIR, 'reader-light.png') });
  // bar per mockup: back chevron, title, Saturs, Aa, notes with count
  assert.equal(await page.textContent('#title'), 'Pride and Prejudice');
  for (const s of ['.reader-bar .back', '#toc-btn', '#aa-btn', '#notes-link']) assert.ok(await page.isVisible(s), s);
  assert.equal(await bgOf(page, '#viewer'), 'rgb(255, 255, 255)');
  await openAa(page);
  assert.equal(await page.textContent('#font-val'), '100%');
  const pressed = sel => page.$$eval(sel, bs => bs.filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.textContent.replace('Aa', '')));
  assert.deepEqual(await pressed('#theme-row button'), ['Gaiša']);
  assert.deepEqual(await pressed('#lh-row button'), ['Vidēja']);
  assert.deepEqual(await pressed('#margin-row button'), ['Vidējas']);
  await page.screenshot({ path: path.join(fixtures.DIR, 'reader-aa.png') });
  // sepia: page, reader box and bar follow; the book's hard-coded black text is recoloured
  await page.click('[data-theme="sepia"]');
  await page.waitForTimeout(300);
  assert.equal(await bgOf(page, '#viewer'), 'rgb(251, 246, 236)');
  assert.deepEqual(await frameEval(page, () => ({ bg: getComputedStyle(document.documentElement).backgroundColor, p: getComputedStyle(document.querySelector('p')).color })),
    { bg: 'rgb(251, 246, 236)', p: 'rgb(43, 33, 24)' });
  // line spacing, margins, size
  await page.click('[data-lh="2"]'); await page.waitForTimeout(300);
  const lh = await frameEval(page, () => { const s = getComputedStyle(document.querySelector('p')); return parseFloat(s.lineHeight) / parseFloat(s.fontSize); });
  assert.ok(Math.abs(lh - 1.7) < 0.02, 'line height ' + lh);
  await page.click('[data-margin="2"]'); await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.folioEpub.engine.view.renderer.getAttribute('gap')), '11%');
  await page.click('#font-inc'); await page.waitForTimeout(200);
  assert.equal(await page.textContent('#font-val'), '110%');
  await closeAa(page);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(fixtures.DIR, 'reader-sepia.png') });
  // persisted for this book
  await page.reload(); await ready(page); await page.waitForFunction(() => window.folioEpub?.location?.cfi); await page.waitForTimeout(400);
  assert.deepEqual(await page.evaluate(() => window.folioEpub.prefs), { font: 110, lh: 2, margin: 2, hideScans: false });
  assert.equal(await page.getAttribute('.screen-book', 'data-theme'), 'sepia');
  assert.equal(await page.evaluate(() => window.folioEpub.engine.view.renderer.getAttribute('gap')), '11%');
  // another book: theme is global, spacing/margins are its own (size defaults to the last one used)
  await page.goto(BASE + '#/library'); await ready(page);
  await addFiles(page, [fx.epub], 2);
  await page.click('.tile[aria-label^="Testa grāmata"]'); await ready(page);
  await page.waitForFunction(() => window.folioEpub?.location?.cfi);
  assert.equal(await page.getAttribute('.screen-book', 'data-theme'), 'sepia');
  assert.deepEqual(await page.evaluate(() => window.folioEpub.prefs), { font: 110, lh: 1, margin: 1, hideScans: false });
  // dark: a true dark page
  await openAa(page); await page.click('[data-theme="dark"]'); await closeAa(page);
  await page.waitForTimeout(300);
  assert.equal(await bgOf(page, '#viewer'), 'rgb(0, 0, 0)');
  assert.deepEqual(await frameEval(page, () => ({ bg: getComputedStyle(document.documentElement).backgroundColor, p: getComputedStyle(document.querySelector('p')).color, cs: getComputedStyle(document.documentElement).colorScheme })),
    { bg: 'rgb(0, 0, 0)', p: 'rgb(220, 220, 224)', cs: 'dark' });
  assert.equal(await bgOf(page, '.reader-status'), 'rgb(0, 0, 0)');
  await page.goto(BASE + '#/library'); await ready(page);
  await page.click('.tile[aria-label^="Pride"]'); await ready(page);
  await page.waitForFunction(() => window.folioEpub?.location?.cfi); await page.waitForTimeout(600);
  assert.equal(await page.getAttribute('.screen-book', 'data-theme'), 'dark');
  await noToast(page);
  await page.screenshot({ path: path.join(fixtures.DIR, 'reader-dark.png') });
  await context.close();
});

// screenshots decoded in a helper page (no PNG decoder in Node): luminance at the given points
async function pixelLuma(helper, png, points) {
  return helper.evaluate(async ({ b64, points }) => {
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    return points.map(([x, y]) => { const d = g.getImageData(x, y, 1, 1).data; return Math.round(0.2126 * d[0] + 0.7152 * d[1] + 0.0722 * d[2]); });
  }, { b64: png.toString('base64'), points });
}

test('reader: dark theme — no white flash while turning pages, also into a new chapter (sampled screenshots)', async () => {
  const { context, page } = await openIn('foliate', fx.prose);
  await openAa(page); await page.click('[data-theme="dark"]'); await closeAa(page);
  await page.evaluate(() => window.folioEpub.setChrome(false));
  await page.waitForTimeout(400);
  const helper = await context.newPage();
  const vw = IPHONE.viewport.width, vh = IPHONE.viewport.height, dpr = IPHONE.deviceScaleFactor;
  // page margins (no text): the left/right edge strips and the gap under the top edge, plus the status strip
  const pts = [];
  for (let y = 90; y < vh - 80; y += 60) pts.push([3, y], [vw - 3, y]);
  pts.push([vw / 2, vh - 6], [8, 20]);
  const scaled = pts.map(([x, y]) => [Math.round(x * dpr), Math.round(y * dpr)]);
  let shots = 0, max = 0, sections = new Set();
  for (let i = 0; i < 26; i++) {
    const turn = page.evaluate(() => window.folioEpub.engine.next());
    for (let k = 0; k < 2; k++) {
      const l = await pixelLuma(helper, await page.screenshot(), scaled);
      shots++; max = Math.max(max, ...l);
    }
    await turn;
    sections.add(await page.evaluate(() => window.folioEpub.location.chapter));
  }
  console.log(`    ${shots} screenshots while turning ${[...sections].join(' → ')}; brightest margin pixel ${max}`);
  assert.ok(sections.size >= 2, 'crossed into another chapter ' + [...sections]);
  assert.ok(max < 40, `margins stay dark while turning (max luma ${max})`);
  await context.close();
});

test('reader: selection pill below the text — Izcelt saves a highlight, Piezīme opens the note sheet; tap on a highlight edits/deletes it', async () => {
  const { context, page } = await openIn('foliate', fx.prose);
  await noToast(page);
  await page.evaluate(() => window.folioEpub.setChrome(false)); // the drawer's grabber zone must not catch the taps below
  await page.waitForTimeout(300);
  const select = id => frameEval(page, id => {
    const p = document.getElementById(id), r = document.createRange();
    r.setStart(p.firstChild, 0); r.setEnd(p.firstChild, Math.min(60, p.firstChild.length));
    getSelection().removeAllRanges(); getSelection().addRange(r);
    const b = r.getBoundingClientRect(), fb = frameElement.getBoundingClientRect();
    return { bottom: b.bottom + fb.top, x: b.left + fb.left + 20, y: b.top + fb.top + b.height / 4, text: r.toString() };
  }, id);
  const notes = () => page.evaluate(async () => (await (await import('./js/db.js')).annotations.bySource(window.folioEpub.bookId)));
  // 1) Izcelt
  const s1 = await select('c1p1');
  await page.waitForSelector('#sel-pill', { state: 'visible' });
  const pill = await page.$eval('#sel-pill', el => el.getBoundingClientRect());
  assert.ok(pill.top > s1.bottom, `pill (${pill.top}) below the selection (${s1.bottom})`);
  assert.deepEqual(await page.$$eval('#sel-pill button', b => b.map(x => x.textContent.trim())), ['Izcelt', 'Piezīme']);
  await page.screenshot({ path: path.join(fixtures.DIR, 'reader-selection.png') });
  await page.click('#sel-hl');
  await page.waitForFunction(() => document.querySelector('#ncount').textContent === '1');
  let list = await notes();
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].type, list[0].comment, list[0].quote, list[0].chapter], ['highlight', '', s1.text, 'Chapter 1']);
  assert.ok(await page.isHidden('#sel-pill'));
  // 2) Piezīme: quote, comment, tags (+ custom)
  const s3 = await select('c1p3');
  await page.waitForSelector('#sel-pill', { state: 'visible' });
  await page.click('#sel-note');
  await page.waitForSelector('#book-note-sheet.open'); await page.waitForTimeout(250);
  assert.equal(await page.textContent('#bn-quote'), s3.text);
  assert.deepEqual(await page.$$eval('#bn-tags .chip', c => c.map(x => x.textContent)), ['#ideja', '#citāts', '#darbam', '+ cita']);
  await page.fill('#bn-text', 'Slavenais sākums');
  await page.click('#bn-tags [data-tag="citāts"]');
  await page.click('#bn-tags .tag-add'); await page.fill('#bn-tags .tag-input', 'austen'); await page.press('#bn-tags .tag-input', 'Enter');
  await page.waitForSelector('#bn-tags [data-tag="austen"][aria-pressed="true"]');
  await page.screenshot({ path: path.join(fixtures.DIR, 'reader-note-sheet.png') });
  await page.click('#bn-save');
  await page.waitForFunction(() => document.querySelector('#ncount').textContent === '2');
  list = await notes();
  const n2 = list.find(n => n.quote === s3.text);
  assert.deepEqual([n2.type, n2.comment, n2.tags], ['note', 'Slavenais sākums', ['citāts', 'austen']]);
  // 3) tap on the first highlight opens its note; edit
  await page.waitForTimeout(500);
  const pc0 = await page.evaluate(() => window.folioEpub.location.cfi);
  await page.touchscreen.tap(s1.x, s1.y);
  await page.waitForSelector('#book-note-sheet.open');
  assert.equal(await page.textContent('#book-note-sheet h3'), 'Piezīme');
  assert.equal(await page.textContent('#bn-quote'), s1.text);
  assert.ok(await page.isVisible('#bn-delete'));
  await page.fill('#bn-text', 'labots');
  await page.click('#bn-tags [data-tag="ideja"]');
  await page.click('#bn-save');
  await page.waitForFunction(() => !document.querySelector('#book-note-sheet.open'));
  list = await notes();
  const n1 = list.find(n => n.quote === s1.text);
  assert.deepEqual([n1.type, n1.comment, n1.tags], ['note', 'labots', ['ideja']]);
  assert.equal(await page.evaluate(() => window.folioEpub.location.cfi), pc0, 'tapping a highlight does not turn the page');
  // 4) tap again → delete (soft)
  await page.waitForTimeout(300);
  await page.touchscreen.tap(s1.x, s1.y);
  await page.waitForSelector('#book-note-sheet.open');
  await page.click('#bn-delete');
  await page.waitForFunction(() => document.querySelector('#ncount').textContent === '1');
  const all = await page.evaluate(async () => (await (await import('./js/db.js')).annotations.bySource(window.folioEpub.bookId, { deleted: true })));
  assert.equal(all.find(n => n.id === n1.id).deleted, true, 'soft delete');
  // the highlight is gone: tapping there no longer opens a note
  await page.waitForTimeout(400);
  await page.touchscreen.tap(s1.x, s1.y);
  await page.waitForTimeout(700);
  assert.equal(await page.$('#book-note-sheet.open'), null);
  await context.close();
});

/** CFI of a paragraph's first characters, computed by foliate (section index i, element id) */
const cfiOf = (page, i, id, len = 40) => page.evaluate(async ({ i, id, len }) => {
  const v = window.folioEpub.engine.view; const doc = await v.book.sections[i].createDocument();
  const t = doc.getElementById(id).firstChild, r = doc.createRange(); r.setStart(t, 0); r.setEnd(t, len);
  return { cfi: v.getCFI(i, r), quote: r.toString() };
}, { i, id, len });
const touchHold = async (cdp, x, y, ms) => {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await new Promise(r => setTimeout(r, ms));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
};
const cardIds = page => page.$$eval('.note-card', cs => cs.map(c => c.dataset.id));
const centerOf = (page, sel) => page.$eval(sel, el => { el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, l: r.left, w: r.width }; });

test('notes screen (ebook): by chapter with quotes, sort place/time, swipe left → Rediģēt, long press → Dzēst, tap jumps', async () => {
  const { context, page } = await openIn('foliate', fx.prose);
  const id = await page.evaluate(() => window.folioEpub.bookId);
  const A = await cfiOf(page, 2, 'c3p2'), B = await cfiOf(page, 0, 'c1p5'), C = await cfiOf(page, 0, 'c1p1');
  await page.evaluate(async ({ id, A, B, C }) => {
    const { annotations } = await import('./js/db.js');
    await annotations.add({ id: 'nA', sourceId: id, type: 'note', pos: A.cfi, quote: A.quote, comment: 'Trešās nodaļas doma', tags: ['darbam'], chapter: 'Chapter 3', createdAt: '2026-11-01T10:00:00.000Z' });
    await annotations.add({ id: 'nB', sourceId: id, type: 'note', pos: B.cfi, quote: B.quote, comment: 'Pirmā nodaļa, vēlāk', tags: [], chapter: 'Chapter 1', page: '12', createdAt: '2026-11-02T10:00:00.000Z' });
    await annotations.add({ id: 'nC', sourceId: id, type: 'highlight', pos: C.cfi, quote: C.quote, comment: '', tags: [], chapter: 'Chapter 1', createdAt: '2026-11-03T10:00:00.000Z' });
  }, { id, A, B, C });
  await page.goto(BASE + '#/notes/' + id); await ready(page);
  assert.equal(await page.textContent('.page-head h1'), 'Piezīmes · 3');
  assert.deepEqual(await page.$$eval('.notes-list .section-title', t => t.map(x => x.textContent)), ['Chapter 1', 'Chapter 3']);
  assert.deepEqual(await cardIds(page), ['nC', 'nB', 'nA'], 'by place');
  assert.equal(await page.textContent('[data-id="nB"] .note-loc'), 'lpp. 12');
  assert.equal(await page.textContent('[data-id="nC"] .note-loc'), '', 'chapter is already the group title');
  assert.equal(await page.textContent('[data-id="nA"] blockquote.note-quote'), A.quote);
  assert.match(await page.textContent('[data-id="nA"] .note-tags'), /#darbam/);
  // export bar (phase 5): active, target path, not exported yet
  assert.ok(await page.isEnabled('#export-btn'));
  assert.equal(await page.textContent('#export-path'), '→ 50_Lasisana/Gramatas/Jane Austen – Pride and Prejudice.md');
  await noToast(page);
  assert.equal(await page.textContent('#export-note'), '3 neeksportētas piezīmes · Vēl nav eksportēts');
  await page.screenshot({ path: path.join(fixtures.DIR, 'notes-ebook.png') });
  // sort by time (newest first), remembered
  await page.click('#sort-btn'); await page.waitForSelector('#action-sheet.open');
  await page.click('#action-sheet button:has-text("Pēc laika")');
  await page.waitForFunction(() => document.querySelector('#sort-btn')?.dataset.sort === 'time');
  assert.deepEqual(await cardIds(page), ['nC', 'nB', 'nA'], 'newest first (C, B, A)');
  await page.evaluate(async id => { const { annotations } = await import('./js/db.js'); await annotations.update('nA', { createdAt: '2026-11-04T10:00:00.000Z' }); }, id);
  await page.reload(); await ready(page);
  assert.equal(await page.getAttribute('#sort-btn', 'data-sort'), 'time');
  assert.deepEqual(await cardIds(page), ['nA', 'nC', 'nB'], 'newest first');
  assert.equal(await page.$('.notes-list .section-title'), null);
  assert.equal(await page.textContent('[data-id="nC"] .note-loc'), 'Chapter 1', 'flat list: the chapter is on the card');
  await page.click('#sort-btn'); await page.waitForSelector('#action-sheet.open');
  await page.click('#action-sheet button:has-text("Pēc vietas")');
  await page.waitForFunction(() => document.querySelector('#sort-btn')?.dataset.sort === 'place');
  // swipe left → Rediģēt
  const cdp = await context.newCDPSession(page);
  const b = await centerOf(page, '[data-id="nB"]');
  await swipe(page, cdp, b.l + b.w - 20, b.l + 20, b.y);
  await page.waitForSelector('#action-sheet.open');
  assert.deepEqual(await page.$$eval('#action-sheet button', bs => bs.map(x => x.textContent)), ['Rediģēt', 'Dzēst', 'Atcelt']);
  assert.match(page.url(), /#\/notes\//, 'a swipe does not open the note');
  await page.click('#action-sheet button:has-text("Rediģēt")');
  await page.waitForSelector('#book-note-sheet.open'); await page.waitForTimeout(250);
  assert.equal(await page.textContent('#bn-quote'), B.quote);
  assert.equal(await page.inputValue('#bn-text'), 'Pirmā nodaļa, vēlāk');
  await page.fill('#bn-text', 'Pārrakstīts');
  await page.click('#bn-tags [data-tag="ideja"]');
  await page.click('#bn-save');
  await page.waitForFunction(() => document.querySelector('[data-id="nB"] .note-text')?.textContent === 'Pārrakstīts');
  assert.match(await page.textContent('[data-id="nB"] .note-tags'), /#ideja/);
  await page.waitForFunction(() => !document.querySelector('#book-note-sheet')); // slid away
  // long press → Dzēst (soft delete)
  const a = await centerOf(page, '[data-id="nA"]');
  await touchHold(cdp, a.x, a.y, 750);
  await page.waitForSelector('#action-sheet.open');
  await page.click('#action-sheet button:has-text("Dzēst")');
  await page.waitForFunction(() => !document.querySelector('[data-id="nA"]'));
  assert.equal(await page.textContent('.page-head h1'), 'Piezīmes · 2');
  assert.equal(await page.evaluate(async () => (await (await import('./js/db.js')).annotations.get('nA')).deleted), true);
  assert.match(page.url(), /#\/notes\//, 'a long press does not open the note');
  // tap → reader at that place
  await page.click('[data-id="nB"]'); await ready(page);
  await page.waitForFunction(() => window.folioEpub?.location?.cfi);
  const vis = await frameEval(page, () => { const el = document.getElementById('c1p5'); const x = el.getBoundingClientRect().left + frameElement.getBoundingClientRect().left; return x >= -5 && x < parent.innerWidth; });
  assert.ok(vis, 'the noted paragraph is on screen');
  await context.close();
});

test('notes screen (audio): times, groups by m4b chapter, sort, edit and delete, tap plays from there', async () => {
  const { context, page } = await appPage();
  await gotoApp(page);
  await addFiles(page, [fx.chBoth], 1);
  const id = await page.getAttribute('.tile', 'data-id');
  await page.evaluate(async id => {
    const { annotations } = await import('./js/db.js');
    await annotations.add({ id: 'a9', sourceId: id, type: 'note', pos: { file: 0, t: 9 }, comment: 'Beigās', tags: ['ideja'], createdAt: '2026-11-01T10:00:00.000Z' });
    await annotations.add({ id: 'a1', sourceId: id, type: 'note', pos: { file: 0, t: 1 }, comment: 'Sākumā', tags: [], createdAt: '2026-11-02T10:00:00.000Z' });
    await annotations.add({ id: 'a5', sourceId: id, type: 'note', pos: { file: 0, t: 5.5 }, comment: 'Vidū', tags: [], createdAt: '2026-11-03T10:00:00.000Z' });
  }, id);
  await page.goto(BASE + '#/notes/' + id); await ready(page);
  assert.equal(await page.textContent('.back-link'), 'Atskaņotājs');
  assert.deepEqual(await page.$$eval('.notes-list .section-title', t => t.map(x => x.textContent)), ['1. nodaļa · Ievads', '2. nodaļa · Otrā nodaļa', '3. nodaļa · Beigas']);
  assert.deepEqual(await cardIds(page), ['a1', 'a5', 'a9']);
  assert.deepEqual(await page.$$eval('.note-time', t => t.map(x => x.textContent)), ['00:00:01', '00:00:05', '00:00:09']);
  assert.equal(await page.$('.note-card blockquote'), null, 'no quote for audio');
  await noToast(page);
  await page.screenshot({ path: path.join(fixtures.DIR, 'notes-audio.png') });
  await page.click('#sort-btn'); await page.waitForSelector('#action-sheet.open');
  await page.click('#action-sheet button:has-text("Pēc laika")');
  await page.waitForFunction(() => document.querySelector('#sort-btn')?.dataset.sort === 'time');
  assert.deepEqual(await cardIds(page), ['a5', 'a1', 'a9']);
  // edit via long press
  const cdp = await context.newCDPSession(page);
  const c = await centerOf(page, '[data-id="a1"]');
  await touchHold(cdp, c.x, c.y, 750);
  await page.waitForSelector('#action-sheet.open');
  await page.click('#action-sheet button:has-text("Rediģēt")');
  await page.waitForSelector('#book-note-sheet.open');
  assert.equal(await page.textContent('#bn-where'), '00:00:01');
  assert.equal(await page.$('#bn-quote'), null);
  await page.fill('#bn-text', 'Sākumā (labots)');
  await page.click('#bn-save');
  await page.waitForFunction(() => document.querySelector('[data-id="a1"] .note-text')?.textContent === 'Sākumā (labots)');
  await page.waitForFunction(() => !document.querySelector('#book-note-sheet')); // slid away
  // delete via swipe
  const d = await centerOf(page, '[data-id="a9"]');
  await swipe(page, cdp, d.l + d.w - 20, d.l + 20, d.y);
  await page.waitForSelector('#action-sheet.open');
  await page.click('#action-sheet button:has-text("Dzēst")');
  await page.waitForFunction(() => !document.querySelector('[data-id="a9"]'));
  // tap → player at 5.5 s
  await page.click('[data-id="a5"]'); await ready(page);
  await page.waitForFunction(() => window.folioAudio.state.source && Math.abs(window.folioAudio.audio.currentTime - 5.5) < 0.3, null, { timeout: 5000 });
  await page.evaluate(() => window.folioAudio.pause?.() ?? window.folioAudio.audio.pause());
  await context.close();
});

// ---------------------------------------------------------------- 0.4.0: export + backup (phase 5)
const GOLDEN = path.join(ROOT, 'tests', 'golden');
const RIGA = { timezoneId: 'Europe/Riga' };
/** compare with tests/golden/<name>; a missing golden is written (review it!) and the test fails */
function golden(name, text) {
  const f = path.join(GOLDEN, name);
  if (!fs.existsSync(f)) { fs.writeFileSync(f, text); throw new Error(`golden ${name} created – review and rerun`); }
  const want = fs.readFileSync(f, 'utf8');
  if (want !== text) { fs.writeFileSync(f + '.actual', text); assert.equal(text, want, `golden ${name} differs (see ${name}.actual)`); }
}
const BASE_URL = 'https://rancans.github.io/Folio/';
// pure inputs for the golden files: ids chosen so that two block ids collide on 4 hex digits
const AUDIO_SRC = { id: 's-audio-1', kind: 'audiobook', title: 'Domāšana: ātrā un lēnā', author: 'Daniels Kānemans',
  chapters: [{ title: 'Ievads', file: 0, t: 0, abs: 0 }, { title: 'Otrā nodaļa', file: 0, t: 1800, abs: 1800 }, { title: 'Beigas', file: 1, t: 0, abs: 3600 }],
  progress: { pos: { file: 0, t: 2000 }, fraction: 0.4234 }, furthest: { pos: { file: 0, t: 2100 }, absSec: 2100 } };
const AUDIO_FILES = [{ durationSec: 3600 }, { durationSec: 1400 }];
const T = (d, h = 10) => `2026-11-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00.000Z`;
const AUDIO_NOTES = [
  { id: 'a-1234abcd-0001', sourceId: 's-audio-1', type: 'note', pos: { file: 0, t: 95.4 }, comment: 'Sistēma 2 nogurst.', tags: ['ideja', 'darbam'], createdAt: T(1), updatedAt: T(1) },
  { id: 'a-1234ef00-0002', sourceId: 's-audio-1', type: 'note', pos: { file: 0, t: 2000 }, comment: '', tags: ['citāts'], createdAt: T(2), updatedAt: T(2) },
  { id: 'a-9f00aa00-0003', sourceId: 's-audio-1', type: 'note', pos: { file: 0, t: 1900.25 }, comment: '# nav virsraksts\notrā rinda ar [[saiti]] un *zvaigznēm*\n#tags-rindas-sākumā', tags: [], createdAt: T(3), updatedAt: T(3) },
  { id: 'a-77777777-0004', sourceId: 's-audio-1', type: 'note', pos: { file: 1, t: 10 }, comment: 'Dzēsta', tags: [], deleted: true, createdAt: T(4), updatedAt: T(5) },
  { id: 'a-abcdef12-0005', sourceId: 's-audio-1', type: 'note', pos: { file: 1, t: 61 }, comment: 'Otrajā failā', tags: [], createdAt: T(6), updatedAt: T(6) },
];
const PDF_SRC = { id: 's-pdf-1', kind: 'pdf', title: 'Atskaite 2026', author: 'Valsts kontrole', progress: { pos: { page: 7 }, fraction: 7 / 12 } };
const PDF_NOTES = [
  { id: 'a-77aa0001-0001', sourceId: 's-pdf-1', type: 'note', pos: { page: 5, rects: [[0.1, 0.42, 0.7, 0.03]] }, page: '5', chapter: 'Secinājumi', quote: 'Budžets pārsniegts par 12 %', comment: 'Pārbaudīt', tags: ['darbam'], createdAt: T(3), updatedAt: T(3) },
  { id: 'a-77aa0002-0002', sourceId: 's-pdf-1', type: 'note', pos: { page: 2 }, page: '2', chapter: 'Ievads', quote: '', comment: 'Skenēta lapa – tabula', tags: [], createdAt: T(4), updatedAt: T(4) },
  { id: 'a-77aa0003-0003', sourceId: 's-pdf-1', type: 'highlight', pos: { page: 5, rects: [[0.1, 0.12, 0.6, 0.03]] }, page: '5', chapter: 'Secinājumi', quote: 'Kopsavilkums', comment: '', tags: [], createdAt: T(5), updatedAt: T(5) },
  { id: 'a-77aa0004-0004', sourceId: 's-pdf-1', type: 'note', pos: { page: 9 }, page: '9', chapter: 'Secinājumi', comment: 'dzēsta', deleted: true, createdAt: T(6), updatedAt: T(6) },
];
const EBOOK_SRC = { id: 's-book-1', kind: 'ebook', title: 'Pride and Prejudice', author: 'Jane Austen', progress: { pos: 'epubcfi(/6/8!/4/2/1:0)', fraction: 0.985 }, furthest: { fraction: 0.985 } };
const EBOOK_NOTES = [
  { id: 'e-c0ffee00-0001', sourceId: 's-book-1', type: 'note', pos: 'epubcfi(/6/4!/4/10,/1:0,/1:40)', quote: 'It is a truth universally acknowledged,\nthat a single man', comment: 'Slavenais sākums', tags: ['citāts'], chapter: 'Chapter 1', page: '3', createdAt: T(3), updatedAt: T(3) },
  { id: 'e-0badf00d-0002', sourceId: 's-book-1', type: 'highlight', pos: 'epubcfi(/6/4!/4/2,/1:0,/1:20)', quote: 'Chapter one opening', comment: '', tags: [], chapter: 'Chapter 1', fraction: 0.0612, createdAt: T(4), updatedAt: T(4) },
  { id: 'e-deadbeef-0003', sourceId: 's-book-1', type: 'highlight', pos: 'epubcfi(/6/6!/4/8,/1:0,/1:12)', quote: 'Mr. Bingley', comment: '', tags: ['ideja'], chapter: 'Chapter 2', createdAt: T(5), updatedAt: T(5) },
  { id: 'e-00000000-0004', sourceId: 's-book-1', type: 'note', pos: 'epubcfi(/6/6!/4/2,/1:0,/1:5)', quote: 'gone', comment: 'dzēsta', tags: [], chapter: 'Chapter 2', deleted: true, createdAt: T(5), updatedAt: T(6) },
];
const NOW = '2026-12-05T19:14:37.000Z'; // 21:14 in Riga

test('export: file names, folders, Markdown golden files (audiobook, ebook), JSON, obsidian:// URL', async () => {
  const { context, page } = await appPage(RIGA);
  await gotoApp(page);
  const r = await page.evaluate(async ({ AUDIO_SRC, AUDIO_FILES, AUDIO_NOTES, EBOOK_SRC, EBOOK_NOTES, PDF_SRC, PDF_NOTES, NOW, BASE_URL }) => {
    const X = await import('./js/export.js');
    const now = new Date(NOW);
    return {
      names: [
        X.fileName({ title: 'Domāšana: ātrā / lēnā?', author: 'D. Kānemans' }),
        X.fileName({ title: 'A "quoted" <b>|*#^[x]', author: '' }),
        X.fileName({ title: '  ...Trīs   punkti.  ', author: 'Autors\\ar\\slīpsvītrām' }),
        X.fileName({ title: '', author: '' }),
      ],
      paths: ['ebook', 'audiobook', 'youtube', 'pdf'].map(kind => X.obsidianPath({ kind, title: 'T', author: 'A' })),
      audio: X.toMarkdown({ src: AUDIO_SRC, notes: AUDIO_NOTES, files: AUDIO_FILES, base: BASE_URL, now }),
      ebook: X.toMarkdown({ src: EBOOK_SRC, notes: EBOOK_NOTES, base: BASE_URL, now }),
      pdf: X.toMarkdown({ src: PDF_SRC, notes: PDF_NOTES, base: BASE_URL, now }),
      pdfJson: X.toJSON({ src: PDF_SRC, notes: PDF_NOTES, now }),
      json: X.toJSON({ src: EBOOK_SRC, notes: EBOOK_NOTES, now }),
      url: X.obsidianUrl({ vault: 'Max', path: X.obsidianPath(EBOOK_SRC), md: 'a & b #c\n?x=1 100%' }),
      big: X.obsidianUrl({ vault: 'Max', path: 'p.md', md: 'ā'.repeat(12000) }).length > X.OBSIDIAN_URL_WARN,
    };
  }, { AUDIO_SRC, AUDIO_FILES, AUDIO_NOTES, EBOOK_SRC, EBOOK_NOTES, PDF_SRC, PDF_NOTES, NOW, BASE_URL });
  assert.deepEqual(r.names, ['D. Kānemans – Domāšana ātrā lēnā.md', 'A quoted b x.md', 'Autors ar slīpsvītrām – Trīs punkti.md', 'Bez nosaukuma.md']);
  assert.deepEqual(r.paths, ['50_Lasisana/Gramatas/A – T.md', '50_Lasisana/Audiogramatas/A – T.md', '50_Lasisana/Video/A – T.md', '50_Lasisana/PDF/A – T.md']);
  golden('audiobook.md', r.audio);
  golden('ebook.md', r.ebook);
  golden('pdf.md', r.pdf);
  assert.deepEqual(r.pdfJson.annotations.map(a => a.location_label), ['lpp. 2', 'lpp. 5', 'lpp. 5']);
  assert.equal(r.pdfJson.source.obsidian_path, '50_Lasisana/PDF/Valsts kontrole – Atskaite 2026.md');
  for (const md of [r.audio, r.ebook, r.pdf]) {
    const ids = md.match(/\^f-[0-9a-f]+/g);
    assert.equal(new Set(ids).size, ids.length, 'block ids unique');
    assert.doesNotMatch(md, /Dzēsta|dzēsta/, 'deleted notes are not exported');
  }
  assert.match(r.audio, /\^f-1234$/m); assert.match(r.audio, /\^f-1234e/); // collision → longer id
  assert.match(r.audio, /^status: lasu$/m); assert.match(r.ebook, /^status: izlasīta$/m);
  assert.match(r.audio, /^exported: 2026-12-05T21:14$/m);
  // JSON (plan structure)
  assert.deepEqual(Object.keys(r.json), ['book_title', 'media_type', 'exported_at', 'source', 'annotations']);
  assert.deepEqual([r.json.book_title, r.json.media_type, r.json.exported_at], ['Pride and Prejudice', 'ebook', NOW]);
  assert.equal(r.json.annotations.length, 3);
  assert.deepEqual(Object.keys(r.json.annotations[0]), ['id', 'type', 'pos', 'location_label', 'chapter', 'quote', 'comment', 'tags', 'created_at', 'updated_at']);
  assert.deepEqual(r.json.annotations.map(a => a.location_label), ['Chapter 1 · 6%', 'lpp. 3', 'Chapter 2']);
  // obsidian://new
  const u = new URL(r.url);
  assert.equal(u.protocol, 'obsidian:');
  assert.equal(u.searchParams.get('vault'), 'Max');
  assert.equal(u.searchParams.get('file'), '50_Lasisana/Gramatas/Jane Austen – Pride and Prejudice');
  assert.equal(u.searchParams.get('content'), 'a & b #c\n?x=1 100%');
  assert.equal(u.searchParams.get('overwrite'), 'true');
  assert.ok(r.big, 'a > 60 KB URL is flagged');
  await context.close();
});

/** stub the share sheet: records what would be shared */
const stubShare = (page, can = true) => page.evaluate(can => {
  window.__shared = [];
  navigator.canShare = () => can;
  navigator.share = async d => { const f = d.files[0]; window.__shared.push({ name: f.name, type: f.type, text: await f.text() }); };
}, can);
const shared = async page => { await page.waitForFunction(() => window.__shared?.length); return page.evaluate(() => window.__shared.shift()); };

test('export from the notes screen: share sheet with the .md file, download fallback, JSON, Kopēt, Atvērt Obsidian (+ size warning)', async () => {
  const { context, page } = await openIn('foliate', fx.prose, RIGA);
  const id = await page.evaluate(() => window.folioEpub.bookId);
  const C = await cfiOf(page, 0, 'c1p3', 70);
  await page.evaluate(async ({ id, C }) => {
    const { annotations } = await import('./js/db.js');
    await annotations.add({ id: 'x1', sourceId: id, type: 'note', pos: C.cfi, quote: C.quote, comment: 'Netherfield – svarīgi', tags: ['ideja'], chapter: 'Chapter 1', fraction: 0.02 });
  }, { id, C });
  await page.goto(BASE + '#/notes/' + id); await ready(page);
  await stubShare(page);
  await page.click('#export-btn');
  const md = await shared(page);
  assert.equal(md.name, 'Jane Austen – Pride and Prejudice.md');
  assert.equal(md.type, 'text/markdown');
  assert.match(md.text, /^---\ntype: avots\nkind: ebook\ntitle: "Pride and Prejudice"\nauthor: "Jane Austen"\n/);
  const link = md.text.match(/### \[Chapter 1 · 2%\]\((.+)\)/)[1];
  assert.ok(link.startsWith(BASE + '#/book/'), 'link built from this app address: ' + link);
  fs.writeFileSync(path.join(fixtures.DIR, 'shared.md'), md.text);
  await page.waitForFunction(() => /^Eksportēts: šodien \d\d:\d\d$/.test(document.querySelector('#export-note').textContent));
  const src = await page.evaluate(async id => (await (await import('./js/db.js')).sources.get(id)), id);
  assert.equal(src.obsidianPath, '50_Lasisana/Gramatas/Jane Austen – Pride and Prejudice.md');
  assert.ok(src.lastExportedAt);
  await noToast(page);
  await page.screenshot({ path: path.join(fixtures.DIR, 'notes-export.png') });
  // the shared link opens the reader at the note
  await page.goto(link.replace(/^.*?#/, BASE + '#')); await ready(page);
  await page.waitForFunction(() => window.folioEpub?.location?.cfi);
  assert.ok(await frameEval(page, () => { const el = document.getElementById('c1p3'); const x = el.getBoundingClientRect().left + frameElement.getBoundingClientRect().left; return x >= -5 && x < parent.innerWidth; }), 'deep link lands on the note');
  await page.goto(BASE + '#/notes/' + id); await ready(page);
  // no file sharing → download
  await stubShare(page, false);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#export-btn')]);
  assert.equal(dl.suggestedFilename(), 'Jane Austen – Pride and Prejudice.md');
  assert.equal(fs.readFileSync(await dl.path(), 'utf8').split('\n')[1], 'type: avots');
  // JSON
  await stubShare(page);
  await page.click('#export-json');
  const js = await shared(page);
  assert.equal(js.name, 'Jane Austen – Pride and Prejudice.json');
  const data = JSON.parse(js.text);
  assert.equal(data.annotations[0].comment, 'Netherfield – svarīgi');
  // Kopēt
  await page.evaluate(() => { window.__copied = null; navigator.clipboard.writeText = async t => { window.__copied = t; }; });
  await page.click('#export-copy');
  await page.waitForFunction(() => window.__copied);
  assert.match(await page.evaluate(() => window.__copied), /^---\ntype: avots/);
  // Atvērt Obsidian
  await page.evaluate(() => { window.__opened = null; window.__folioOpenUrl = u => { window.__opened = u; }; });
  await page.click('#export-obsidian');
  await page.waitForFunction(() => window.__opened);
  const ou = new URL(await page.evaluate(() => window.__opened));
  assert.equal(ou.searchParams.get('file'), '50_Lasisana/Gramatas/Jane Austen – Pride and Prejudice');
  assert.match(ou.searchParams.get('content'), /Netherfield – svarīgi/);
  // too long for a URL: warning that suggests sharing instead
  await page.evaluate(async id => { const { annotations } = await import('./js/db.js'); await annotations.add({ sourceId: id, type: 'note', pos: 'epubcfi(/6/6!/4/2)', comment: 'garš '.repeat(15000) }); }, id);
  await page.evaluate(() => { window.__opened = null; });
  await page.click('#export-obsidian');
  await page.waitForSelector('#confirm-sheet.open');
  assert.equal(await page.textContent('#confirm-sheet h3'), 'Piezīmes ir par garu saitei');
  assert.match(await page.textContent('#confirm-sheet p'), /\d+ KB/);
  await page.click('#confirm-ok');
  const big = await shared(page);
  assert.ok(big.text.length > 60000 && !(await page.evaluate(() => window.__opened)), 'shared as a file, no URL opened');
  await context.close();
});

const clearDB = page => page.evaluate(async () => {
  const { tx } = await import('./js/db.js');
  await tx(['sources', 'files', 'annotations', 'settings'], 'readwrite', s => { for (const st of Object.values(s)) st.clear(); });
});
const allNotesSorted = page => page.evaluate(async () => (await (await import('./js/db.js')).annotations.all()).sort((a, b) => a.id.localeCompare(b.id)));
async function importBackupFile(page, data) {
  await page.evaluate(() => { delete document.querySelector('.screen-settings').dataset.lastImport; });
  await page.setInputFiles('#backup-input', { name: 'rezerve.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
  await page.waitForFunction(() => document.querySelector('.screen-settings')?.dataset.lastImport);
  return JSON.parse(await page.getAttribute('.screen-settings', 'data-last-import'));
}

test('backup: export everything → wipe → import restores 100%; twice adds nothing; newest wins; notes rejoin a re-added book', async () => {
  const { context, page } = await appPage();
  await gotoApp(page);
  await addFiles(page, [fx.epub], 1);
  await addFiles(page, [fx.b1, fx.b2], 2);
  const ids = await page.evaluate(async () => {
    const { sources, annotations, settings } = await import('./js/db.js');
    const all = await sources.all();
    const book = all.find(s => s.kind === 'ebook'), audio = all.find(s => s.kind === 'audiobook');
    await sources.setProgress(book.id, { pos: 'epubcfi(/6/2!/4/2)', fraction: 0.3, label: 'Pirmā nodaļa' });
    await annotations.add({ id: 'b1', sourceId: book.id, type: 'note', pos: 'epubcfi(/6/2!/4/6[c1p2],/1:0,/1:21)', quote: 'Nodaļa 1, rindkopa 2.', comment: 'Grāmatas piezīme', tags: ['ideja'], chapter: 'Pirmā nodaļa' });
    await annotations.add({ id: 'b2', sourceId: book.id, type: 'highlight', pos: 'epubcfi(/6/2!/4/8)', quote: 'Izcēlums', comment: '' });
    await annotations.add({ id: 'u1', sourceId: audio.id, type: 'note', pos: { file: 1, t: 2 }, comment: 'Audio piezīme', tags: ['darbam'] });
    await annotations.add({ id: 'u2', sourceId: audio.id, type: 'note', pos: { file: 0, t: 1 }, comment: 'Izdzēsta' });
    await annotations.remove('u2');
    await settings.set('readerTheme', 'sepia');
    await settings.set('noteTags', ['mans']);
    return { book: book.id, audio: audio.id };
  });
  const before = await allNotesSorted(page);
  await page.goto(BASE + '#/settings'); await ready(page);
  assert.equal(await page.textContent('#backup-last'), 'nekad');
  await stubShare(page);
  await page.click('#backup-export');
  const file = await shared(page);
  assert.match(file.name, /^folio-rezerve-\d{4}-\d\d-\d\d\.json$/);
  const data = JSON.parse(file.text);
  assert.deepEqual(Object.keys(data), ['format', 'schemaVersion', 'appVersion', 'exportedAt', 'sources', 'annotations', 'settings']);
  assert.deepEqual([data.format, data.schemaVersion, data.appVersion], ['folio-backup', 1, '0.7.0']);
  assert.equal(data.sources.length, 2);
  for (const s of data.sources) assert.ok(!('coverBlob' in s) && !('fileIds' in s), 'metadata only');
  const au = data.sources.find(s => s.kind === 'audiobook');
  assert.ok(au.cover?.startsWith('data:image/') && au.cover.length < 70000, 'small cover as a data URL');
  assert.equal(data.annotations.length, 4);
  assert.equal(data.annotations.find(a => a.id === 'u2').deleted, true, 'deleted flags included');
  assert.equal(data.settings.readerTheme, 'sepia');
  assert.ok(!('lastBackupAt' in data.settings));
  await page.waitForFunction(() => /^šodien/.test(document.querySelector('#backup-last').textContent));
  await noToast(page);
  await page.screenshot({ path: path.join(fixtures.DIR, 'settings-backup.png'), fullPage: true });

  // wipe → import
  await clearDB(page);
  await page.reload(); await ready(page);
  let r = await importBackupFile(page, data);
  assert.deepEqual([r.sourcesAdded, r.notesAdded, r.notesUpdated], [2, 4, 0]);
  assert.deepEqual(r.missing.sort(), ['Testa audiogrāmata', 'Testa grāmata']);
  assert.deepEqual(await allNotesSorted(page), before, 'every note restored exactly (incl. the deleted one)');
  assert.equal(await page.evaluate(async () => (await (await import('./js/db.js')).settings.get('readerTheme'))), 'sepia');
  await page.waitForFunction(() => document.querySelectorAll('#missing-list .cell').length === 2);
  assert.deepEqual((await page.$$eval('#missing-list .cell span:first-child', c => c.map(x => x.textContent))).sort(), ['Trūkst fails: Testa audiogrāmata', 'Trūkst fails: Testa grāmata']);
  await noToast(page);
  await page.screenshot({ path: path.join(fixtures.DIR, 'settings-missing.png'), fullPage: true });
  // the same backup again: nothing changes
  r = await importBackupFile(page, data);
  assert.deepEqual([r.sourcesAdded, r.notesAdded, r.notesUpdated, r.settings], [0, 0, 0, 0]);
  assert.deepEqual(await allNotesSorted(page), before);
  // newest wins: a newer edit and a newer deletion come in, an older edit does not
  const later = new Date(Date.now() + 3600e3).toISOString(), older = '2000-01-01T00:00:00.000Z';
  const d2 = JSON.parse(JSON.stringify(data));
  Object.assign(d2.annotations.find(a => a.id === 'b1'), { comment: 'Jaunāka versija', updatedAt: later });
  Object.assign(d2.annotations.find(a => a.id === 'u1'), { deleted: true, updatedAt: later });
  Object.assign(d2.annotations.find(a => a.id === 'b2'), { comment: 'Vecāka versija', updatedAt: older });
  r = await importBackupFile(page, d2);
  assert.deepEqual([r.notesAdded, r.notesUpdated], [0, 2]);
  const after = Object.fromEntries((await allNotesSorted(page)).map(a => [a.id, a]));
  assert.equal(after.b1.comment, 'Jaunāka versija');
  assert.equal(after.u1.deleted, true);
  assert.equal(after.b2.comment, '', 'older edit ignored');
  // re-adding the book's file: its notes and reading place come back to it
  await page.goto(BASE + '#/library'); await ready(page);
  await addFiles(page, [fx.epub], 1);
  const now = await page.evaluate(async () => {
    const { sources, annotations } = await import('./js/db.js');
    const s = (await sources.all()).find(x => x.kind === 'ebook');
    return { id: s.id, progress: s.progress?.fraction, notes: (await annotations.bySource(s.id)).map(n => n.id).sort(), orphans: (await sources.all({ removed: true })).filter(x => x.orphan).map(x => x.title) };
  });
  assert.notEqual(now.id, ids.book);
  assert.deepEqual(now.notes, ['b1', 'b2']);
  assert.equal(now.progress, 0.3);
  assert.deepEqual(now.orphans, ['Testa audiogrāmata']);
  await page.click(`.tile[data-id="${now.id}"]`); await ready(page);
  await page.waitForFunction(() => window.folioEpub?.notes?.length === 2);
  // and importing the backup once more (book now under a new id) still adds nothing
  await page.goto(BASE + '#/settings'); await ready(page);
  r = await importBackupFile(page, d2);
  assert.deepEqual([r.sourcesAdded, r.notesAdded, r.notesUpdated], [0, 0, 0]);
  assert.deepEqual(r.missing, ['Testa audiogrāmata']);
  await context.close();
});

test('backup reminder: notes changed since the backup AND (≥ 7 days OR ≥ 10 notes); "Taisīt" makes a backup; ✕ hides it for 3 days (fake clock)', async () => {
  const { context, page } = await appPage();
  await gotoApp(page);
  const pure = await page.evaluate(async () => {
    const { backupReminder: f, daysWord } = await import('./js/backup.js');
    const D = 86400000, now = Date.parse('2026-12-05T12:00:00Z'), iso = t => new Date(t).toISOString();
    const note = (t, extra = {}) => ({ createdAt: iso(t), updatedAt: iso(t), ...extra });
    const many = (k, t) => Array.from({ length: k }, () => note(t));
    return {
      none: f({ notes: [], now }),
      neverOld: f({ notes: [note(now - 20 * D)], now }),
      neverNew: f({ notes: [note(now - 3 * D)], now }),
      neverWeek: f({ notes: [note(now - 7 * D)], now }),
      oldNoChange: f({ lastBackupAt: iso(now - 20 * D), notes: [note(now - 30 * D)], now }),
      oldChanged: f({ lastBackupAt: iso(now - 20 * D), notes: [note(now - 30 * D), note(now - D)], now }),
      week: f({ lastBackupAt: iso(now - 10 * D), notes: [note(now - D)], now }),
      sixDays: f({ lastBackupAt: iso(now - 6 * D), notes: [note(now - D)], now }),
      nine: f({ lastBackupAt: iso(now - 2 * D), notes: many(9, now - D), now }),
      ten: f({ lastBackupAt: iso(now - 2 * D), notes: many(10, now - D), now }),
      deletion: f({ lastBackupAt: iso(now - 8 * D), notes: [note(now - 30 * D, { updatedAt: iso(now - D), deleted: true })], now }),
      snoozed: f({ lastBackupAt: iso(now - 20 * D), bannerUntil: iso(now + D), notes: [note(now - D)], now }),
      words: [1, 14, 20, 21, 11, 31].map(n => daysWord(n)),
    };
  });
  assert.deepEqual(pure, { none: null, neverOld: { days: 20, count: 1 }, neverNew: null, neverWeek: { days: 7, count: 1 }, oldNoChange: null,
    oldChanged: { days: 20, count: 1 }, week: { days: 10, count: 1 }, sixDays: null, nine: null, ten: { days: 2, count: 10 },
    deletion: { days: 8, count: 1 }, snoozed: null, words: ['dienu', 'dienas', 'dienas', 'dienu', 'dienas', 'dienu'] });
  // in the library
  await addFiles(page, [fx.epub], 1);
  await page.evaluate(async () => {
    const { annotations, settings, sources } = await import('./js/db.js');
    const s = (await sources.all())[0];
    await settings.set('lastBackupAt', new Date(Date.now() - 20 * 86400000).toISOString());
    await annotations.add({ sourceId: s.id, type: 'note', pos: 'epubcfi(/6/2!/4/2)', comment: 'jauna' });
  });
  await page.reload(); await ready(page);
  await page.waitForSelector('#backup-banner');
  assert.equal(await page.textContent('#backup-banner span'), 'Rezerves kopija nav taisīta 20 dienas');
  await noToast(page);
  await page.screenshot({ path: path.join(fixtures.DIR, 'backup-banner.png') });
  await page.click('#backup-dismiss');
  await page.waitForFunction(() => !document.querySelector('#backup-banner'));
  await page.reload(); await ready(page);
  assert.equal(await page.$('#backup-banner'), null, 'dismissed');
  // 4 days later it is back
  await page.clock.install({ time: Date.now() + 4 * 86400000 });
  await page.reload(); await ready(page);
  await page.waitForSelector('#backup-banner');
  assert.equal(await page.textContent('#backup-banner span'), 'Rezerves kopija nav taisīta 24 dienas');
  await stubShare(page);
  await page.click('#backup-now');
  const f = await shared(page);
  assert.equal(JSON.parse(f.text).annotations.length, 1);
  await page.waitForFunction(() => !document.querySelector('#backup-banner'));
  await context.close();
});

test('library search finds notes (comment, quote, tags; without diacritics) and a hit jumps to the place', async () => {
  const { context, page } = await openIn('foliate', fx.prose);
  const id = await page.evaluate(() => window.folioEpub.bookId);
  const C = await cfiOf(page, 0, 'c1p3', 95);
  await page.goto(BASE + '#/library'); await ready(page);
  await addFiles(page, [fx.chBoth], 2);
  await page.evaluate(async ({ id, C }) => {
    const { annotations, sources } = await import('./js/db.js');
    const a = (await sources.all()).find(s => s.kind === 'audiobook');
    await annotations.add({ id: 's1', sourceId: id, type: 'note', pos: C.cfi, quote: C.quote, comment: 'Kaimiņu muiža', tags: ['ideja'], chapter: 'Chapter 1', page: '2' });
    await annotations.add({ id: 's2', sourceId: a.id, type: 'note', pos: { file: 0, t: 5.5 }, comment: 'Sistēma nogurst', tags: ['darbam'] });
    await annotations.add({ id: 's3', sourceId: a.id, type: 'note', pos: { file: 0, t: 9 }, comment: 'sistēma dzēsta' });
    await annotations.remove('s3');
  }, { id, C });
  await page.reload(); await ready(page);
  const hits = () => page.$$eval('.note-hit', h => h.map(x => x.dataset.note));
  await page.fill('#search', 'netherfield');               // in the quote
  await page.waitForSelector('#note-hits');
  assert.deepEqual(await hits(), ['s1']);
  assert.equal(await page.textContent('#note-hits .section-title'), 'Piezīmes · 1');
  assert.match(await page.textContent('.note-hit .nh-src'), /Pride and Prejudice · lpp\. 2/);
  await page.fill('#search', 'sistema');                   // comment, no diacritics; the deleted one is not found
  await page.waitForFunction(() => document.querySelectorAll('.note-hit').length === 1);
  assert.deepEqual(await hits(), ['s2']);
  assert.match(await page.textContent('.note-hit .nh-src'), /Nodaļu grāmata · 00:00:05/);
  await noToast(page);
  await page.screenshot({ path: path.join(fixtures.DIR, 'library-note-search.png') });
  await page.fill('#search', '#ideja');                    // tag
  await page.waitForFunction(() => document.querySelector('.note-hit')?.dataset.note === 's1');
  await page.fill('#search', 'zzzz');
  await page.waitForFunction(() => !document.querySelector('#note-hits'));
  // a hit jumps: audio → player at the time
  await page.fill('#search', 'nogurst');
  await page.waitForSelector('.note-hit');
  await page.click('.note-hit'); await ready(page);
  await page.waitForFunction(() => window.folioAudio.state.source && Math.abs(window.folioAudio.audio.currentTime - 5.5) < 0.3, null, { timeout: 5000 });
  // ebook → reader at the note
  await page.goto(BASE + '#/library'); await ready(page);
  await page.fill('#search', 'muiza');
  await page.click('.note-hit[data-note="s1"]'); await ready(page);
  await page.waitForFunction(() => window.folioEpub?.location?.cfi);
  assert.ok(await frameEval(page, () => { const el = document.getElementById('c1p3'); const x = el.getBoundingClientRect().left + frameElement.getBoundingClientRect().left; return x >= -5 && x < parent.innerWidth; }));
  await context.close();
});

// ---------------------------------------------------------------- 0.5.0: polish (phase 6)
/**
 * In-page accessibility audit of what is visible now: every control has a name and a ≥ 44×44 px hit area
 * (measured by hit-testing, so an invisible ::before that enlarges a slim control counts), and text has
 * contrast ≥ 4.5 (≥ 3 for large text) against the background actually behind it.
 */
const a11yAudit = (page, { skip = [] } = {}) => page.evaluate(skip => {
  const out = [];
  const parse = c => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p[3] ?? 1 }; };
  const over = (top, bot) => ({ r: top.r * top.a + bot.r * (1 - top.a), g: top.g * top.a + bot.g * (1 - top.a), b: top.b * top.a + bot.b * (1 - top.a), a: 1 });
  const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  function bgOf(el) {
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.backgroundImage !== 'none' && !/gradient/.test(cs.backgroundImage)) return null; // image: unknown
      const c = parse(cs.backgroundColor);
      if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; }
    }
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    if (!layers.length || layers.at(-1).a < 1) bg = parse(getComputedStyle(document.body).backgroundColor) ?? bg;
    for (const l of layers.reverse()) bg = over(l, bg);
    return bg;
  }
  const visible = el => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || +cs.opacity === 0) return false;
    const cx = Math.min(Math.max(r.left + r.width / 2, 1), innerWidth - 1), cy = Math.min(Math.max(r.top + r.height / 2, 1), innerHeight - 1);
    const hit = document.elementFromPoint(cx, cy);
    return !!hit && (el.contains(hit) || hit.contains(el));
  };
  const label = el => (el.getAttribute('aria-label') || (el.getAttribute('aria-labelledby') && document.getElementById(el.getAttribute('aria-labelledby'))?.textContent) ||
    [...(el.labels ?? [])].map(l => l.textContent).join(' ') || (el.matches('input, textarea') ? el.placeholder : '') || el.textContent || el.title || el.querySelector('img')?.alt || '').trim();
  const desc = el => `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : ''} “${(label(el) || '').slice(0, 30)}”`;
  const owns = (el, x, y) => { const h = document.elementFromPoint(x, y); return !!h && el.contains(h); };
  for (const el of document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [tabindex]:not([tabindex="-1"])')) {
    if (skip.some(s => el.matches(s)) || el.disabled || !visible(el)) continue;
    if (!label(el)) out.push('no name: ' + desc(el));
    if (el.matches('input[type=range]')) continue; // a slider is as wide as the screen; its thumb is the target
    // a switch or checkbox whose whole row (its <label>) is the target
    if ([...(el.labels ?? [])].some(l => { const r = l.getBoundingClientRect(); return r.width >= 43.5 && r.height >= 43.5; })) continue;
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const h = r.height >= 44 - 0.5 || (owns(el, cx, cy - 21.5) && owns(el, cx, cy + 21.5));
    const w = r.width >= 44 - 0.5 || (owns(el, cx - 21.5, cy) && owns(el, cx + 21.5, cy));
    if (!h || !w) out.push(`small target ${Math.round(r.width)}×${Math.round(r.height)}: ${desc(el)}`);
  }
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  for (let n; (n = walker.nextNode());) {
    const el = n.parentElement;
    if (!el || seen.has(el) || !n.textContent.trim() || el.closest('svg, [aria-hidden="true"], .cover, .tile .cover, script, style, noscript') || skip.some(s => el.closest(s))) continue;
    seen.add(el);
    if (!visible(el) && !visible(el.closest('button, a, .cell, div') ?? el)) continue;
    if (el.closest('button:disabled')) continue;
    const cs = getComputedStyle(el);
    const fg = parse(cs.color), bg = bgOf(el);
    if (!fg || !bg) continue;
    let op = 1; for (let e = el; e; e = e.parentElement) op *= +getComputedStyle(e).opacity;
    const c = ratio(over({ ...fg, a: fg.a * op }, bg), bg);
    const size = parseFloat(cs.fontSize), bold = +cs.fontWeight >= 700;
    const need = size >= 24 || (size >= 18.66 && bold) ? 3 : 4.5;
    if (c < need - 0.005) out.push(`contrast ${c.toFixed(2)} < ${need}: ${desc(el)} “${n.textContent.trim().slice(0, 30)}” ${cs.color} on rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)})`);
  }
  return [...new Set(out)];
}, skip);

test('accessibility: names, 44 px targets and text contrast on every screen and sheet (light + dark), focus ring, reduced motion', async () => {
  const report = {};
  const check = async (page, where, opts) => { const r = await a11yAudit(page, opts); if (r.length) report[where] = r; };
  for (const scheme of ['light', 'dark']) {
    const { context, page } = await appPage({ colorScheme: scheme, reducedMotion: 'reduce' });
    await gotoApp(page);
    await check(page, `${scheme}: empty library`);
    await addFiles(page, [fx.prose], 1);
    await addFiles(page, [fx.chBoth], 2);
    const ids = await page.evaluate(async () => {
      const { sources, annotations, settings } = await import('./js/db.js');
      const all = await sources.all(), book = all.find(s => s.kind === 'ebook'), audio = all.find(s => s.kind === 'audiobook');
      await annotations.add({ sourceId: book.id, type: 'note', pos: 'epubcfi(/6/4!/4/2)', quote: 'Q', comment: 'Komentārs', tags: ['ideja'], chapter: 'Chapter 1' });
      await annotations.add({ sourceId: audio.id, type: 'note', pos: { file: 0, t: 3 }, comment: 'Audio komentārs', tags: ['darbam'] });
      await settings.set('lastBackupAt', new Date(Date.now() - 40 * 86400000).toISOString());
      await settings.set('noteDrafts', { [audio.id]: { key: audio.id, sourceId: audio.id, sourceKind: 'audiobook', sourceTitle: audio.title, kind: 'new', what: 'audio', origin: 'player', pos: { file: 0, t: 5 }, abs: 5, absAtOpen: 5, comment: 'Nepabeigts', tags: [], createdAt: new Date().toISOString() } });
      return { book: book.id, audio: audio.id };
    });
    await page.reload(); await ready(page);
    assert.ok(await page.$('#backup-banner'));
    assert.ok(await page.$('.draft-card') && await page.$('#unexported-row') && await page.$('.tile .new-badge'));
    await check(page, `${scheme}: library + banner`);
    await page.evaluate(() => import('./js/db.js').then(m => m.settings.set('noteDrafts', {}))); // the player would reopen it
    await page.fill('#search', 'koment'); await page.waitForSelector('.note-hit');
    await check(page, `${scheme}: search`);
    await page.fill('#search', '');
    // long press → delete confirmation; Esc closes it
    await page.dispatchEvent('.tile', 'contextmenu');
    await page.waitForSelector('#confirm-sheet.open'); await page.waitForTimeout(300);
    await check(page, `${scheme}: delete sheet`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#confirm-sheet.open'));
    await gotoApp(page, '#/settings');
    await check(page, `${scheme}: settings`);
    await page.evaluate(() => scrollTo(0, 99999));
    await check(page, `${scheme}: settings (end)`);
    await gotoApp(page, '#/notes/' + ids.book);
    await check(page, `${scheme}: notes (book)`);
    await gotoApp(page, '#/notes/' + ids.audio);
    await check(page, `${scheme}: notes (audio)`);
    for (const theme of ['light', 'sepia', 'dark']) {
      await page.evaluate(t => import('./js/db.js').then(m => m.settings.set('readerTheme', t)), theme);
      await gotoApp(page, '#/book/' + ids.book);
      await page.waitForFunction(() => window.folioEpub?.location?.cfi); await page.waitForTimeout(300);
      await check(page, `${scheme}: reader ${theme}`);
    }
    await openAa(page);
    await check(page, `${scheme}: reader Aa`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#aa-sheet.open'));
    await showBar(page); await page.click('#toc-btn'); await page.waitForSelector('#toc-sheet.open'); await page.waitForTimeout(300);
    await check(page, `${scheme}: reader contents`);
    await page.keyboard.press('Escape');
    await page.keyboard.press('n');
    await page.waitForSelector('#book-note-sheet.open'); await page.waitForTimeout(300);
    await check(page, `${scheme}: book note sheet`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#book-note-sheet'));
    await gotoApp(page, '#/audio/' + ids.audio);
    await check(page, `${scheme}: player`);
    for (const id of ['rate', 'sleep', 'chapters', 'note']) {
      await page.click('#' + id); await page.waitForSelector('.screen-audio .sheet.open'); await page.waitForTimeout(300);
      await check(page, `${scheme}: player ${id} sheet`);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.screen-audio .sheet.open'));
    }
    await page.click('#play'); await page.waitForFunction(() => !window.folioAudio.audio.paused);
    await gotoApp(page, '#/library');
    await page.waitForSelector('#mini-player:not([hidden])');
    await check(page, `${scheme}: library + mini player`);
    await page.evaluate(() => window.folioAudio.audio.pause());
    if (scheme === 'light') {
      // keyboard focus is visible: a 2 px accent outline
      await page.keyboard.press('Tab');
      const ring = await page.evaluate(() => { const el = document.activeElement, cs = getComputedStyle(el); return { visible: el.matches(':focus-visible'), style: cs.outlineStyle, width: parseFloat(cs.outlineWidth) }; });
      assert.ok(ring.visible && ring.style === 'solid' && ring.width >= 2, JSON.stringify(ring));
      // reduced motion: sheets do not slide
      assert.equal(await page.evaluate(() => { const d = document.createElement('div'); d.className = 'sheet'; document.body.append(d); const t = getComputedStyle(d).transitionDuration; d.remove(); return t; }), '1e-05s');
    }
    await context.close();
  }
  if (Object.keys(report).length) console.log(JSON.stringify(report, null, 1));
  assert.deepEqual(report, {});
});

test('PWA audit: manifest complete, icons (any + maskable, Apple sizes) real and right size, theme-color light/dark, starts offline, no console errors', async () => {
  const { context, page } = await appPage();
  const problems = [];
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) problems.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', e => problems.push('pageerror: ' + e.message));
  await gotoApp(page);
  const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  for (const k of ['name', 'short_name', 'description', 'id', 'start_url', 'scope', 'display', 'background_color', 'theme_color', 'lang', 'icons']) assert.ok(m[k], 'manifest.' + k);
  assert.equal(m.display, 'standalone');
  assert.ok(m.short_name.length <= 12);
  const has = (purpose, size) => m.icons.some(i => (i.purpose ?? 'any').split(' ').includes(purpose) && i.sizes === size);
  for (const p of ['any', 'maskable']) for (const sz of ['192x192', '512x512']) assert.ok(has(p, sz), `${p} ${sz} icon`);
  // the page links what iOS needs
  const head = await page.evaluate(() => ({
    manifest: document.querySelector('link[rel=manifest]')?.href,
    apple: [...document.querySelectorAll('link[rel=apple-touch-icon]')].map(l => ({ href: l.getAttribute('href'), sizes: l.getAttribute('sizes') })),
    icons: [...document.querySelectorAll('link[rel=icon]')].map(l => ({ href: l.getAttribute('href'), sizes: l.getAttribute('sizes') })),
    themes: [...document.querySelectorAll('meta[name=theme-color]')].map(x => [x.media, x.content]),
    viewport: document.querySelector('meta[name=viewport]')?.content, lang: document.documentElement.lang,
    title: document.title, description: document.querySelector('meta[name=description]')?.content,
    capable: document.querySelector('meta[name=apple-mobile-web-app-capable]')?.content,
  }));
  assert.ok(head.manifest && head.title && head.description && head.lang === 'lv' && head.capable === 'yes');
  assert.match(head.viewport, /width=device-width/); assert.match(head.viewport, /viewport-fit=cover/);
  assert.deepEqual(head.themes, [['(prefers-color-scheme: light)', '#F2F2F7'], ['(prefers-color-scheme: dark)', '#000000']]);
  assert.deepEqual(head.apple.filter(a => a.sizes).map(a => a.sizes).sort(), ['120x120', '152x152', '167x167', '180x180']);
  // every icon exists, decodes, has the declared size, no transparency (iOS paints it black); maskable keeps
  // its artwork inside the 80 % safe circle
  const all = [...m.icons.map(i => ({ href: i.src, sizes: i.sizes, purpose: i.purpose })), ...head.apple, ...head.icons];
  for (const ic of all) {
    const info = await page.evaluate(async ({ href, purpose }) => {
      const r = await fetch(href); if (!r.ok) return { status: r.status };
      const bmp = await createImageBitmap(await r.blob());
      const c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext('2d'); g.drawImage(bmp, 0, 0);
      const d = g.getImageData(0, 0, bmp.width, bmp.height).data, w = bmp.width;
      let opaque = true, outside = 0;
      const bg = [d[0], d[1], d[2]];
      for (let y = 0; y < bmp.height; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (d[i + 3] < 255) opaque = false;
        const dx = x + 0.5 - w / 2, dy = y + 0.5 - w / 2;
        if (purpose === 'maskable' && Math.hypot(dx, dy) > w * 0.4 && Math.abs(d[i] - bg[0]) + Math.abs(d[i + 1] - bg[1]) + Math.abs(d[i + 2] - bg[2]) > 24) outside++;
      }
      return { status: r.status, size: `${bmp.width}x${bmp.height}`, opaque, outside };
    }, ic);
    assert.equal(info.status, 200, ic.href);
    if (ic.sizes) assert.equal(info.size, ic.sizes, ic.href);
    assert.ok(info.opaque, 'opaque: ' + ic.href);
    assert.equal(info.outside, 0, 'maskable artwork outside the safe zone: ' + ic.href);
  }
  // installable in Chromium's eyes: the manifest parses and the SW controls the page
  const parsed = await (await context.newCDPSession(page)).send('Page.getAppManifest');
  assert.deepEqual(parsed.errors, []);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload(); await ready(page);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 10000 });
  // a cold start offline (start_url) shows the library
  await context.setOffline(true);
  await page.goto(new URL(m.start_url, BASE).href); await ready(page);
  assert.ok(await page.$('#empty'));
  await context.setOffline(false);
  // a walk through every screen logs nothing
  await addFiles(page, [fx.prose], 1); await addFiles(page, [fx.chBoth], 2);
  const ids = await page.evaluate(async () => { const all = await (await import('./js/db.js')).sources.all(); return all.map(s => [s.kind, s.id]); });
  for (const [kind, id] of ids) {
    await gotoApp(page, (kind === 'ebook' ? '#/book/' : '#/audio/') + id);
    if (kind === 'ebook') await page.waitForFunction(() => window.folioEpub?.location?.cfi);
    await gotoApp(page, '#/notes/' + id);
  }
  await gotoApp(page, '#/settings'); await gotoApp(page, '#/library');
  await page.waitForTimeout(300);
  // known and intended: book iframes need allow-scripts + allow-same-origin for WebKit event listeners; the CSP
  // (script-src 'self', inherited by the blob: frames) is what stops scripts inside books (see index.html)
  assert.deepEqual(problems.filter(p => !/allow-scripts and allow-same-origin/.test(p)), []);
  await context.close();
});

const bodyBg = page => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const metaColors = page => page.$$eval('meta[name=theme-color]', ms => ms.map(m => m.content));
test('theme: Auto / Gaiša / Tumša in settings overrides the system on every screen, survives a restart, status bar colour follows', async () => {
  const css = fs.readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
  const blocks = [...css.matchAll(/:root(?::not\(\[data-theme="light"\]\)|\[data-theme="dark"\]) \{([^}]*)\}/g)].map(b => b[1].replace(/\/\*.*?\*\//g, '').replace(/\s+/g, ' ').trim()).filter(b => b.includes('--bg'));
  assert.equal(blocks.length, 2); assert.equal(blocks[0], blocks[1], 'the two dark token blocks are the same');
  const { context, page } = await appPage({ colorScheme: 'dark' });
  await gotoApp(page);
  assert.equal(await bodyBg(page), 'rgb(0, 0, 0)', 'Auto follows the system (dark)');
  await addFiles(page, [fx.chBoth], 1);
  const id = await page.getAttribute('.tile', 'data-id');
  await gotoApp(page, '#/settings');
  assert.deepEqual(await page.$$eval('#app-theme button', bs => bs.map(b => [b.textContent, b.getAttribute('aria-pressed')])), [['Auto', 'true'], ['Gaiša', 'false'], ['Tumša', 'false']]);
  await page.click('[data-app-theme="light"]');
  assert.equal(await bodyBg(page), 'rgb(242, 242, 247)');
  assert.deepEqual(await metaColors(page), ['#F2F2F7', '#F2F2F7']);
  await noToast(page);
  await page.screenshot({ path: path.join(fixtures.DIR, 'settings-theme-light.png') });
  // the first paint after a restart already has it (localStorage), and the setting is stored
  await page.goto(BASE + '#/library');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
  await ready(page);
  assert.equal(await page.evaluate(() => import('./js/db.js').then(m => m.settings.get('appTheme'))), 'light');
  for (const h of ['#/library', '#/notes/' + id, '#/audio/' + id, '#/settings']) { await gotoApp(page, h); assert.equal(await bodyBg(page), 'rgb(242, 242, 247)', h); }
  // Tumša on a light system
  await page.emulateMedia({ colorScheme: 'light' });
  await page.click('[data-app-theme="dark"]');
  assert.deepEqual(await metaColors(page), ['#000000', '#000000']);
  for (const h of ['#/library', '#/notes/' + id, '#/audio/' + id, '#/settings']) {
    await gotoApp(page, h);
    assert.equal(await bodyBg(page), 'rgb(0, 0, 0)', h);
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.screen')).color), 'rgb(255, 255, 255)', h);
  }
  await gotoApp(page, '#/library');
  await page.screenshot({ path: path.join(fixtures.DIR, 'library-dark.png') });
  await gotoApp(page, '#/settings');
  await page.screenshot({ path: path.join(fixtures.DIR, 'settings-theme-dark.png') });
  // back to Auto: the system decides again
  await page.click('[data-app-theme="auto"]');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), undefined);
  assert.equal(await bodyBg(page), 'rgb(242, 242, 247)');
  assert.deepEqual(await metaColors(page), ['#F2F2F7', '#000000']);
  await page.emulateMedia({ colorScheme: 'dark' });
  assert.equal(await bodyBg(page), 'rgb(0, 0, 0)');
  await context.close();
});

test('keyboard (iPad/Mac/PC): reader arrows/PageUp/PageDown/space, N note, Esc; player space, ←/→ 15/30 s, N, Esc', async () => {
  const { context, page } = await openIn('foliate', fx.prose);
  const loc = () => page.evaluate(async () => { await window.folioEpub.engine.whenIdle?.(); await new Promise(r => setTimeout(r, 150)); return window.folioEpub.location.cfi; });
  const press = async key => { const before = await loc(); await page.keyboard.press(key); await page.waitForFunction(b => window.folioEpub.location.cfi !== b, before, { timeout: 5000 }).catch(() => {}); return [before, await loc()]; };
  await page.mouse.click(5, 300); // focus the page outside the book
  const start = await loc();
  for (const k of ['ArrowRight', 'PageDown', 'Space', 'ArrowDown']) { const [b, a] = await press(k); assert.notEqual(a, b, k + ' turns forward'); }
  for (const k of ['ArrowLeft', 'PageUp', 'Shift+Space', 'ArrowUp']) { const [b, a] = await press(k); assert.notEqual(a, b, k + ' turns back'); }
  assert.equal(await loc(), start, 'four forward, four back');
  // N: a note on this page (no selection), Esc cancels, N + text + Saglabāt saves
  await page.keyboard.press('n');
  await page.waitForSelector('#book-note-sheet.open');
  assert.equal(await page.textContent('#book-note-sheet h3'), 'Piezīme lapai');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#book-note-sheet'));
  assert.equal(await loc(), start, 'Esc did not turn the page');
  await page.keyboard.press('N');
  await page.waitForSelector('#book-note-sheet.open');
  await page.fill('#bn-text', 'No tastatūras');
  await page.click('#bn-save');
  await page.waitForFunction(() => window.folioEpub.notes.some(n => n.comment === 'No tastatūras'));
  // typing in the sheet never turned pages
  assert.equal(await loc(), start);
  // Aa sheet: Esc closes it, arrows do not turn pages while it is open
  await showBar(page); await page.click('#aa-btn'); await page.waitForSelector('#aa-sheet.open');
  await page.keyboard.press('ArrowRight');
  assert.equal(await loc(), start);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#aa-sheet.open'));
  // player
  await page.goto(BASE + '#/library'); await ready(page);
  await addFiles(page, [fx.long], 2);
  await page.click('.tile[data-kind="audiobook"]'); await ready(page);
  await page.keyboard.press('Space');
  await page.waitForFunction(() => !window.folioAudio.audio.paused);
  await page.keyboard.press('Space');
  await page.waitForFunction(() => window.folioAudio.audio.paused);
  const t0 = await page.evaluate(() => window.folioAudio.audio.currentTime);
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(t => Math.abs(window.folioAudio.audio.currentTime - (t + 30)) < 0.5, t0);
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(t => Math.abs(window.folioAudio.audio.currentTime - (t + 15)) < 0.5, t0);
  await page.keyboard.press('n');
  await page.waitForSelector('#note-sheet.open');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#note-sheet.open'));
  // a focused button keeps space for itself (no double toggle)
  await page.focus('#fwd30');
  const t1 = await page.evaluate(() => window.folioAudio.audio.currentTime);
  await page.keyboard.press('Space');
  await page.waitForFunction(t => window.folioAudio.audio.currentTime > t + 25, t1);
  assert.ok(await page.evaluate(() => window.folioAudio.audio.paused), 'space on a button pressed the button only');
  await context.close();
});

test('errors in Latvian: import fails (storage full) → card, nothing half-saved; missing file → error screen with the notes link; storage line + warning', async () => {
  const { context, page } = await appPage();
  await gotoApp(page);
  // the second book hits "storage full"; the first one is added
  await page.evaluate(() => { window.folioTest = { failImport: { name: 'pride', error: 'QuotaExceededError' } }; });
  await page.setInputFiles('#add-input', [fx.epub, fx.prose]);
  await page.waitForSelector('#import-error');
  await page.waitForFunction(() => document.querySelector('#import-progress').hidden);
  assert.equal(await page.getAttribute('#import-error', 'data-code'), 'quota');
  assert.match(await page.textContent('#import-error'), /Neizdevās pievienot.*Krātuve ir pilna/s);
  assert.equal((await tiles(page)).length, 1);
  const leftovers = await page.evaluate(async () => { const { files, sources } = await import('./js/db.js'); return [(await files.all()).length, (await sources.all({ removed: true })).length]; });
  assert.deepEqual(leftovers, [1, 1], 'no file record of the failed book');
  await noToast(page);
  await page.screenshot({ path: path.join(fixtures.DIR, 'import-error.png') });
  assert.deepEqual(await a11yAudit(page), []);
  await page.click('#import-error-close');
  assert.ok(!(await page.$('#import-error')));
  await page.evaluate(() => { window.folioTest = null; });
  // the book's bytes disappear (iOS evicted them): the reader explains and links the notes
  await addFiles(page, [fx.chBoth], 2);
  const [book, audio] = await page.evaluate(async () => {
    const { sources, files } = await import('./js/db.js'), store = await import('./js/store.js');
    const all = await sources.all(), b = all.find(s => s.kind === 'ebook'), a = all.find(s => s.kind === 'audiobook');
    for (const s of [b, a]) for (const f of await files.bySource(s.id)) await store.remove(f.id, f.backend);
    return [b.id, a.id];
  });
  await gotoApp(page, '#/book/' + book);
  await page.waitForSelector('#error-state');
  assert.equal(await page.getAttribute('#error-state', 'data-code'), 'missing');
  assert.equal(await page.textContent('#error-state h2'), 'Fails nav atrasts');
  assert.equal(await page.getAttribute('#error-notes', 'href'), '#/notes/' + encodeURIComponent(book));
  assert.equal(await page.getAttribute('#view > .screen', 'class'), 'screen screen-error', 'app colours, not the reader page');
  await noToast(page);
  await page.screenshot({ path: path.join(fixtures.DIR, 'missing-file.png') });
  assert.deepEqual(await a11yAudit(page), []);
  await page.keyboard.press('ArrowRight'); // the failed reader left no key handler behind
  await gotoApp(page, '#/audio/' + audio);
  await page.waitForSelector('#error-state[data-code="missing"]');
  await gotoApp(page, '#/library');
  assert.ok(await page.isHidden('#mini-player'), 'no mini player for a book that cannot play');
  await gotoApp(page, '#/book/nav-tadas');
  assert.equal(await page.getAttribute('#error-state', 'data-code'), 'nosource');
  // settings: usage with share and bar; nearly full → warning
  await gotoApp(page, '#/settings');
  assert.match(await page.textContent('#usage'), / no .* · (< 1|\d+) %$/);
  assert.ok(await page.isHidden('#storage-warn'));
  await page.evaluate(() => { navigator.storage.estimate = async () => ({ usage: 9.6e9, quota: 1e10 }); });
  await page.reload(); await ready(page);
  await page.evaluate(() => { navigator.storage.estimate = async () => ({ usage: 9.6e9, quota: 1e10 }); });
  await gotoApp(page, '#/library'); await gotoApp(page, '#/settings');
  await page.waitForSelector('#storage-warn:not([hidden])');
  assert.match(await page.textContent('#storage-warn'), /gandrīz pilna/);
  assert.match(await page.textContent('#usage'), /96 %/);
  await noToast(page);
  await page.screenshot({ path: path.join(fixtures.DIR, 'settings-storage-full.png') });
  await context.close();
});

// ---------------------------------------------------------------- 0.6.0: PDF (phase 6b)
/** the page document on screen (PDF: one iframe per page), once pdf.js has drawn it */
async function pdfFrame(page, n) {
  for (let i = 0; i < 150; i++) {
    for (const f of page.frames()) {
      if (f === page.mainFrame() || f.isDetached()) continue;
      try { if (await f.evaluate(() => !!document.getElementById('folio-hl') && document.body.dataset.text != null)) {
        if (n == null || await page.evaluate(n => window.folioEpub?.location?.page === String(n), n)) return f;
      } } catch {}
    }
    await page.waitForTimeout(100);
  }
  throw new Error('PDF page not rendered' + (n ? ' (page ' + n + ')' : ''));
}
const pdfPage = page => page.evaluate(() => window.folioEpub?.location?.page);
const waitPdfPage = (page, n) => page.waitForFunction(n => window.folioEpub?.location?.page === String(n), n, { timeout: 8000 });
async function openPdf(file, extra = {}) {
  const { context, page } = await appPage(extra);
  const csp = []; // the page's strict CSP must hold: pdf.js, its worker and fonts come from 'self'
  page.on('console', m => { if (/Content Security Policy|Refused to/.test(m.text())) csp.push(m.text()); });
  page.on('pageerror', e => csp.push('pageerror ' + e.message));
  await gotoApp(page);
  await addFiles(page, [file], 1);
  const id = await page.getAttribute('.tile', 'data-id');
  await page.click('.tile'); await ready(page);
  await pdfFrame(page);
  return { context, page, id, csp };
}
/** select the text layer line that starts with `start` (as a finger would), in the page's iframe */
const selectPdfLine = (frame, start) => frame.evaluate(start => {
  const span = [...document.querySelectorAll('.textLayer span')].find(s => s.textContent.startsWith(start));
  const r = document.createRange(); r.selectNodeContents(span);
  getSelection().removeAllRanges(); getSelection().addRange(r);
  const b = span.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
}, start);

test('PDF: import (title, author, cover from the file), open, tap/swipe/keys turn pages, Saturs from the outline, jump to page, zoom, place remembered', async () => {
  const { context, page, id, csp } = await openPdf(fx.pdf);
  await page.goto(BASE + '#/library'); await ready(page);
  const [t] = await tiles(page);
  assert.deepEqual([t.label, t.kind, t.img, t.meta.trim()], ['Teksta PDF, Testa Autors', 'pdf', true, 'PDF · 8%']);
  await page.click('[data-filter="book"]');
  assert.equal((await tiles(page)).length, 1, 'PDFs are under Grāmatas');
  await page.click('.tile'); await ready(page);
  let f = await pdfFrame(page, 1);
  assert.match(await f.evaluate(() => document.querySelector('.textLayer').textContent), /marker1/);
  assert.equal(await page.textContent('#status'), 'Ievads · lpp. 1 no 12');
  assert.equal(await page.textContent('#status-pct'), '8%');
  // the page fits the screen (fit-page), centred, with the app colour around it
  const fit = await page.evaluate(() => { const v = document.querySelector('#viewer').getBoundingClientRect(); return { vw: v.width, vh: v.height }; });
  const fr = await f.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  assert.ok(fr.w <= fit.vw + 1 && fr.h <= fit.vh + 1 && (Math.abs(fr.w - fit.vw) < 2 || Math.abs(fr.h - fit.vh) < 2), JSON.stringify({ fr, fit }));
  // tap right / left edge, keys, swipe
  await page.mouse.click(fit.vw - 15, 400);
  await waitPdfPage(page, 2);
  await page.keyboard.press('ArrowRight'); await waitPdfPage(page, 3);
  await page.keyboard.press('PageDown'); await waitPdfPage(page, 4);
  const cdp = await context.newCDPSession(page);
  await swipe(page, cdp, 320, 80, 420); await waitPdfPage(page, 5);
  await swipe(page, cdp, 80, 320, 420); await waitPdfPage(page, 4);
  await page.mouse.click(15, 400); await waitPdfPage(page, 3);
  f = await pdfFrame(page, 3);
  assert.match(await f.evaluate(() => document.querySelector('.textLayer').textContent), /marker3/);
  // Saturs = the PDF outline; Pāriet uz lapu
  await showBar(page); await page.click('#toc-btn'); await page.waitForSelector('#toc-sheet.open');
  assert.deepEqual(await page.$$eval('#toc-list li', ls => ls.map(l => [l.textContent.trim(), l.classList.contains('current')])), [['Ievads', true], ['Otra dala', false], ['Beigas', false]]);
  assert.ok(await page.isVisible('#goto-page'));
  assert.equal(await page.textContent('#page-of'), 'no 12');
  assert.equal(await page.inputValue('#page-input'), '3');
  await page.click('#toc-list li:nth-child(3)');
  await waitPdfPage(page, 10);
  assert.equal(await page.textContent('#status'), 'Beigas · lpp. 10 no 12');
  await showBar(page); await page.click('#toc-btn'); await page.waitForSelector('#toc-sheet.open');
  await page.fill('#page-input', '7'); await page.click('#page-go');
  await waitPdfPage(page, 7);
  await showBar(page); await page.click('#toc-btn'); await page.waitForSelector('#toc-sheet.open');
  await page.fill('#page-input', '13'); await page.click('#page-go');
  await page.waitForSelector('.toast:not([hidden])');
  assert.equal(await page.textContent('.toast'), 'Lapa 13 nav atrasta');
  await page.keyboard.press('Escape'); await noToast(page);
  // Aa = zoom only (no font/theme/spacing for a PDF)
  await openAa(page);
  assert.equal(await page.textContent('#aa-title'), 'Skats');
  assert.ok(await page.isHidden('#theme-row') && await page.isHidden('#font-range') && await page.isVisible('#zoom-row'));
  assert.equal(await page.getAttribute('[data-zoom="fit-page"]', 'aria-pressed'), 'true');
  await page.click('[data-zoom="fit-width"]');
  await page.keyboard.press('Escape');
  f = await pdfFrame(page, 7);
  await page.waitForTimeout(400);
  const wide = await f.evaluate(() => innerWidth);
  assert.ok(Math.abs(wide - fit.vw) < 2, `fit-width: page ${wide} = screen ${fit.vw}`);
  assert.equal((await page.evaluate(id => import('./js/db.js').then(m => m.sources.get(id)), id)).reader.zoom, 'fit-width');
  await noToast(page);
  await page.screenshot({ path: path.join(fixtures.DIR, 'pdf-reader.png') });
  // the place is remembered (page + fraction)
  await page.waitForTimeout(500);
  const src = await page.evaluate(id => import('./js/db.js').then(m => m.sources.get(id)), id);
  assert.deepEqual(src.progress.pos, { page: 7 });
  assert.ok(Math.abs(src.progress.fraction - 7 / 12) < 1e-9);
  await page.goto(BASE + '#/library'); await ready(page);
  assert.match((await tiles(page))[0].meta, /PDF · 58%/);
  await page.click('.tile'); await ready(page);
  await waitPdfPage(page, 7);
  assert.deepEqual(csp, []);
  await context.close();
});

test('PDF: select text → Izcelt / Piezīme with the quote, highlight drawn and tappable; page note; scanned PDF has page notes only; notes screen, ?page= link, export', async () => {
  const { context, page, id } = await openPdf(fx.pdf);
  let f = await pdfFrame(page, 1);
  await page.evaluate(() => window.folioEpub.setChrome(false));
  // highlight
  let at = await selectPdfLine(f, 'It is a truth');
  await page.waitForSelector('#sel-pill.show');
  await page.click('#sel-hl');
  await page.waitForFunction(() => window.folioEpub.notes.length === 1);
  let n = await page.evaluate(() => window.folioEpub.notes[0]);
  assert.equal(n.quote, 'It is a truth universally acknowledged, that a single man in');
  assert.equal(n.page, '1'); assert.equal(n.pos.page, 1);
  assert.ok(n.pos.rects.length >= 1 && n.pos.rects.every(r => r.every(v => v >= 0 && v <= 1)), JSON.stringify(n.pos));
  const mark = await f.evaluate(() => { const i = document.querySelector('#folio-hl i'); const b = i?.getBoundingClientRect(); return b && { x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width }; });
  assert.ok(mark && Math.abs(mark.x - at.x) < 3 && Math.abs(mark.y - at.y) < 3, `highlight over the line: ${JSON.stringify({ mark, at })}`);
  await noToast(page);
  await page.screenshot({ path: path.join(fixtures.DIR, 'pdf-highlight.png') });
  // tap the highlight → its note
  const box = await (await f.frameElement()).boundingBox();
  await page.mouse.click(box.x + at.x, box.y + at.y);
  await page.waitForSelector('#book-note-sheet.open');
  assert.equal(await page.textContent('#bn-quote'), 'It is a truth universally acknowledged, that a single man in');
  await page.fill('#bn-text', 'Slavenais sākums');
  await page.click('#bn-save');
  await page.waitForFunction(() => window.folioEpub.notes[0].comment === 'Slavenais sākums');
  // Piezīme with a quote on page 2
  await page.keyboard.press('ArrowRight'); await waitPdfPage(page, 2);
  f = await pdfFrame(page, 2);
  await selectPdfLine(f, 'possession of');
  await page.waitForSelector('#sel-pill.show');
  await page.click('#sel-note');
  await page.waitForSelector('#book-note-sheet.open');
  assert.equal(await page.textContent('#bn-quote'), 'possession of a good fortune, must be in want of a wife.');
  await page.fill('#bn-text', 'Otrā lapa');
  await page.click('#book-note-sheet .chip:has-text("#ideja")');
  await page.click('#bn-save');
  await page.waitForFunction(() => window.folioEpub.notes.length === 2);
  assert.ok(await f.evaluate(() => document.querySelectorAll('#folio-hl i').length >= 1));
  // page note (bar button) on page 3
  await page.keyboard.press('ArrowRight'); await waitPdfPage(page, 3);
  await showBar(page);
  await page.click('#page-note-btn');
  await page.waitForSelector('#book-note-sheet.open');
  assert.equal(await page.textContent('#book-note-sheet h3'), 'Piezīme lapai');
  assert.equal(await page.textContent('#bn-where'), 'Ievads · lpp. 3');
  await page.fill('#bn-text', 'Visa lapa');
  await page.click('#bn-save');
  await page.waitForFunction(() => window.folioEpub.notes.length === 3);
  // a highlight comes back after reopening
  await page.goto(BASE + '#/book/' + id + '?page=1'); await ready(page);
  f = await pdfFrame(page, 1);
  await f.waitForFunction(() => document.querySelectorAll('#folio-hl i').length >= 1);
  // notes screen: place order, lpp. labels, links with ?page=
  await page.goto(BASE + '#/notes/' + id); await ready(page);
  assert.deepEqual(await page.$$eval('.note-loc', ls => ls.map(l => l.textContent)), ['lpp. 1', 'lpp. 2', 'lpp. 3']);
  assert.deepEqual(await page.$$eval('.note-card', cs => cs.map(c => c.getAttribute('href').replace(/^.*\?/, ''))), ['page=1', 'page=2', 'page=3']);
  assert.equal(await page.textContent('#export-path'), '→ 50_Lasisana/PDF/Testa Autors – Teksta PDF.md');
  await stubShare(page);
  await page.click('#export-btn');
  const md = await shared(page);
  assert.match(md.text, /^kind: pdf$/m);
  assert.match(md.text, /^## Ievads$/m);
  assert.match(md.text, new RegExp(`### \\[lpp\\. 2\\]\\(${BASE.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}#/book/${id}\\?page=2&l=lpp\\.%202&s=Teksta%20PDF\\)\\n> possession of a good fortune, must be in want of a wife\\.\\n\\nOtrā lapa\\n#ideja \\^f-[0-9a-f]{4,}`));
  fs.writeFileSync(path.join(fixtures.DIR, 'shared-pdf.md'), md.text);
  assert.match(md.text, /### \[lpp\. 3\]\(.*\?page=3&l=[^)]*\)\n\nVisa lapa\n\^f-/, "a page note has no quote line");
  fs.writeFileSync(path.join(fixtures.DIR, 'shared-pdf.md'), md.text);
  // the card (and the exported link) opens the reader at that page
  await page.click('.note-card >> nth=2');
  await ready(page);
  await waitPdfPage(page, 3);
  await page.goto(BASE + '#/notes/' + id); await ready(page);
  await noToast(page);
  await page.screenshot({ path: path.join(fixtures.DIR, 'pdf-notes.png') });
  // deep link
  await page.goto(BASE + '#/book/' + id + '?page=11'); await ready(page);
  await waitPdfPage(page, 11);
  assert.equal(await page.textContent('#status'), 'Beigas · lpp. 11 no 12');
  // scanned PDF: no text layer, page notes only
  await page.goto(BASE + '#/library'); await ready(page);
  await addFiles(page, [fx.scanPdf], 2);
  const scan = (await tiles(page)).find(t => t.label.startsWith('skenets'));
  assert.ok(scan, 'title from the file name: ' + JSON.stringify(await tiles(page)));
  await page.click(`.tile[data-id="${scan.id}"]`); await ready(page);
  f = await pdfFrame(page, 1);
  assert.equal(await f.evaluate(() => document.body.dataset.text), '0');
  assert.equal(await f.evaluate(() => document.querySelectorAll('.textLayer span').length), 0);
  assert.equal(await page.textContent('#status'), 'lpp. 1 no 4');
  assert.equal(await page.evaluate(() => window.folioEpub.engine.pageHasText(1)), false);
  await page.keyboard.press('n');
  await page.waitForSelector('#book-note-sheet.open');
  assert.equal(await page.textContent('#bn-where'), 'lpp. 1');
  await page.fill('#bn-text', 'Skenēta lapa');
  await page.click('#bn-save');
  await page.waitForFunction(() => window.folioEpub.notes.length === 1);
  assert.deepEqual(await page.evaluate(() => window.folioEpub.notes[0].pos), { page: 1 });
  await noToast(page);
  await page.screenshot({ path: path.join(fixtures.DIR, 'pdf-scan.png') });
  // library search finds PDF notes and jumps to the page
  await page.goto(BASE + '#/library'); await ready(page);
  await page.fill('#search', 'otra lapa');
  await page.waitForSelector('.note-hit');
  assert.match(await page.textContent('.note-hit .nh-src'), /Teksta PDF · lpp\. 2/);
  await page.click('.note-hit'); await ready(page);
  await waitPdfPage(page, 2);
  assert.deepEqual(await a11yAudit(page), []);
  await context.close();
});

test('PDF: backup keeps PDF sources and notes (re-adding the file relinks them); opens offline; a 30 MB PDF is read in small parts', async () => {
  const { context, page, id } = await openPdf(fx.pdf);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.keyboard.press('n'); await page.waitForSelector('#book-note-sheet.open');
  await page.fill('#bn-text', 'Rezervē'); await page.click('#bn-save');
  await page.waitForFunction(() => window.folioEpub.notes.length === 1);
  await page.waitForTimeout(500);
  const data = await page.evaluate(async () => (await import('./js/backup.js')).makeBackup());
  const s = data.sources.find(x => x.kind === 'pdf');
  assert.deepEqual([s.title, s.author, s.progress.pos], ['Teksta PDF', 'Testa Autors', { page: 1 }]);
  assert.deepEqual(data.annotations.map(a => [a.comment, a.pos]), [['Rezervē', { page: 1 }]]);
  await page.goto(BASE + '#/library'); await ready(page);
  await clearDB(page);
  await page.goto(BASE + '#/settings'); await ready(page);
  const r = await importBackupFile(page, data);
  assert.deepEqual([r.sourcesAdded, r.notesAdded, r.missing], [1, 1, ['Teksta PDF']]);
  await page.goto(BASE + '#/library'); await ready(page);
  await addFiles(page, [fx.pdf], 1);
  const back = await page.evaluate(async () => { const { sources, annotations } = await import('./js/db.js'); const s = (await sources.all())[0]; return [(await annotations.bySource(s.id)).map(n => n.comment), s.kind]; });
  assert.deepEqual(back, [['Rezervē'], 'pdf']);
  // offline: pdf.js, its worker and the standard fonts come from the SW cache
  await page.reload(); await ready(page);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 10000 });
  await context.setOffline(true);
  await page.goto(BASE + '#/library'); await ready(page);
  await page.click('.tile'); await ready(page);
  const f = await pdfFrame(page, 1);
  assert.match(await f.evaluate(() => document.querySelector('.textLayer').textContent), /marker1/);
  assert.ok(await f.evaluate(() => document.querySelector('#canvas canvas').width > 0));
  await context.setOffline(false);
  // a big PDF: opening reads only the parts pdf.js asks for
  await page.goto(BASE + '#/library'); await ready(page);
  await addFiles(page, [fx.bigPdf], 2);
  const big = (await tiles(page)).find(t => t.label.startsWith('Liels'));
  await page.evaluate(() => {
    window.__read = 0;
    const slice = Blob.prototype.slice;
    Blob.prototype.slice = function (a = 0, b = this.size, ...rest) { window.__read += Math.max(0, Math.min(b, this.size) - a); return slice.call(this, a, b, ...rest); };
  });
  await page.click(`.tile[data-id="${big.id}"]`); await ready(page);
  const fb = await pdfFrame(page, 1);
  assert.match(await fb.evaluate(() => document.querySelector('.textLayer').textContent), /Big file, page 1/);
  const read = await page.evaluate(() => window.__read);
  assert.ok(read < 2 * 1024 * 1024, `read ${read} bytes of a 30 MB file`);
  await context.close();
});

// ---------------------------------------------------------------- scrolling (lesson from 0.0.5)
// Every list that can grow inside a sheet must scroll by itself: `ul.list { overflow: hidden }` once overrode it.
async function scrollInfo(page, sel) {
  return page.$eval(sel, el => {
    const oy = getComputedStyle(el).overflowY, before = el.scrollTop;
    el.scrollTop = 120;
    const r = { oy, ch: el.clientHeight, sh: el.scrollHeight, moved: el.scrollTop - before, sheetH: el.closest('.sheet')?.clientHeight ?? null, vh: innerHeight };
    el.scrollTop = before;
    return r;
  });
}
const assertScrolls = (r, what) => {
  assert.ok(['auto', 'scroll'].includes(r.oy), `${what}: overflow-y ${r.oy}`);
  assert.ok(r.sh > r.ch && r.moved > 0, `${what}: scrolls ${JSON.stringify(r)}`);
  if (r.sheetH != null) assert.ok(r.sheetH <= r.vh * 0.81 + 1 && r.ch < r.sheetH, `${what}: bounded inside its sheet ${JSON.stringify(r)}`);
};

test('scrolling: reader contents (40 chapters), player chapters/speed/sleep/note sheets, library and settings pages', async () => {
  const { context, page } = await openIn('foliate', fx.many);
  await openContents(page);
  assertScrolls(await scrollInfo(page, '#toc-list'), 'reader contents list');
  // a chapter far down the list can be reached and opened
  await page.locator('#toc-list li >> text=Nodaļa numur 38').scrollIntoViewIfNeeded();
  await page.click('#toc-list li >> text=Nodaļa numur 38');
  await page.waitForFunction(() => window.folioEpub.location.chapter === 'Nodaļa numur 38', null, { timeout: 5000 });

  // player chapter sheet: 30 files
  await page.goto(BASE + '#/library'); await ready(page);
  const many = Array.from({ length: 30 }, (_, i) => ({ name: `ch-${String(i + 1).padStart(2, '0')}.mp3`, mimeType: 'audio/mpeg', buffer: fs.readFileSync(fx.a1) }));
  await page.setInputFiles('#add-input', many);
  await page.waitForFunction(() => document.querySelectorAll('.tile').length === 2 && document.querySelector('#import-progress').hidden, null, { timeout: 60000 });
  await page.click('.tile[data-kind="audiobook"]'); await ready(page);
  await page.click('#chapters');
  await page.waitForSelector('#ch-sheet.open'); await page.waitForTimeout(300);
  assertScrolls(await scrollInfo(page, '#ch-list'), 'player chapter list');
  await page.click('#ch-sheet [data-close]');

  // the other player sheets (speed, sleep, note): on a short screen each sheet scrolls by itself, ≤ 90% of the viewport
  await page.setViewportSize({ width: 393, height: 260 }); // e.g. landscape / big text: content taller than the sheet
  for (const [btn, sheet] of [['#rate', '#speed-sheet'], ['#sleep', '#sleep-sheet'], ['#note', '#note-sheet']]) {
    await page.click(btn);
    await page.waitForSelector(sheet + '.open'); await page.waitForTimeout(300);
    const r = await page.$eval(sheet, el => {
      const oy = getComputedStyle(el).overflowY, before = el.scrollTop;
      el.scrollTop = 120;
      const res = { oy, ch: el.clientHeight, sh: el.scrollHeight, moved: el.scrollTop - before, vh: innerHeight, bottom: el.getBoundingClientRect().bottom };
      el.scrollTop = before;
      return res;
    });
    assert.ok(['auto', 'scroll'].includes(r.oy) && r.sh > r.ch && r.moved > 0, `${sheet} scrolls ${JSON.stringify(r)}`);
    assert.ok(r.ch <= r.vh * 0.9 + 1, `${sheet} fits in 90% of the screen ${JSON.stringify(r)}`);
    await page.click(sheet + (sheet === '#note-sheet' ? ' #note-cancel' : ' [data-close]'));
    await page.waitForFunction(s => !document.querySelector(s).classList.contains('open'), sheet);
  }
  // the chapter list on the short screen too
  await page.click('#chapters'); await page.waitForSelector('#ch-sheet.open'); await page.waitForTimeout(300);
  assertScrolls(await scrollInfo(page, '#ch-list'), 'player chapter list (short screen)');
  await page.click('#ch-sheet [data-close]');

  // pages themselves scroll (document), with enough content
  await page.setViewportSize({ width: 393, height: 400 });
  await page.goto(BASE + '#/library'); await ready(page);
  const doc = await page.evaluate(() => { const se = document.scrollingElement; se.scrollTop = 100; return { oy: getComputedStyle(document.body).overflowY, moved: se.scrollTop }; });
  assert.ok(doc.moved > 0, 'library page scrolls ' + JSON.stringify(doc));
  await page.goto(BASE + '#/settings'); await ready(page);
  assert.ok(await page.evaluate(() => { const se = document.scrollingElement; se.scrollTop = 100; return se.scrollTop > 0; }), 'settings page scrolls');
  await context.close();
});

test('scrolling (0.3.0): "Aa" sheet, book note sheet + long quote, notes list clears the export bar', async () => {
  const { context, page } = await openIn('foliate', fx.prose);
  await page.setViewportSize({ width: 393, height: 300 });
  const sheetScroll = sel => page.$eval(sel, el => {
    const oy = getComputedStyle(el).overflowY, before = el.scrollTop;
    el.scrollTop = 120;
    const r = { oy, ch: el.clientHeight, sh: el.scrollHeight, moved: el.scrollTop - before, vh: innerHeight };
    el.scrollTop = before;
    return r;
  });
  const assertSheet = (r, what) => {
    assert.ok(['auto', 'scroll'].includes(r.oy) && r.sh > r.ch && r.moved > 0, `${what} scrolls ${JSON.stringify(r)}`);
    assert.ok(r.ch <= r.vh * 0.9 + 1, `${what} fits in 90% of the screen ${JSON.stringify(r)}`);
  };
  await openAa(page);
  assertSheet(await sheetScroll('#aa-sheet'), 'Aa sheet');
  await closeAa(page);
  const long = Array.from({ length: 30 }, (_, i) => `Garš citāts, teikums ${i + 1}.`).join(' ');
  await page.evaluate(q => import('./js/note-sheet.js').then(m => { m.noteSheet({ quote: q }); }), long);
  await page.waitForSelector('#book-note-sheet.open'); await page.waitForTimeout(300);
  assertSheet(await sheetScroll('#book-note-sheet'), 'note sheet');
  const q = await sheetScroll('#bn-quote');
  assert.ok(q.oy === 'auto' && q.sh > q.ch && q.moved > 0, 'long quote scrolls inside the sheet ' + JSON.stringify(q));
  await page.click('#bn-cancel');
  // notes list with many notes: the page scrolls and the last card ends above the export bar
  await page.setViewportSize(IPHONE.viewport);
  const id = await page.evaluate(() => window.folioEpub.bookId);
  await page.evaluate(async id => {
    const { annotations } = await import('./js/db.js');
    for (let i = 0; i < 25; i++) await annotations.add({ sourceId: id, type: 'note', pos: `epubcfi(/6/2!/4/${2 * i + 2})`, quote: `Citāts ${i + 1}`, comment: `Piezīme ${i + 1}`, chapter: 'Chapter 1' });
  }, id);
  await page.goto(BASE + '#/notes/' + id); await ready(page);
  const r = await page.evaluate(() => {
    const se = document.scrollingElement; se.scrollTop = se.scrollHeight;
    const last = [...document.querySelectorAll('.note-card')].at(-1).getBoundingClientRect(), bar = document.querySelector('.export-bar').getBoundingClientRect();
    return { moved: se.scrollTop, lastBottom: last.bottom, barTop: bar.top };
  });
  assert.ok(r.moved > 0 && r.lastBottom <= r.barTop, 'notes list scrolls clear of the export bar ' + JSON.stringify(r));
  await context.close();
});

test('real book (local only): foliate opens it, pages 20 times without stalls, jumps to print page 100', async () => {
  if (!fs.existsSync(REAL_BOOK)) { console.log('    SKIPPED: ' + REAL_BOOK + ' not present'); return 'skip'; }
  const t0 = Date.now();
  const { context, page, csp } = await openIn('foliate', REAL_BOOK);
  console.log(`    open ${Date.now() - t0} ms (engine open ${await page.evaluate(() => window.folioEpub.openMs)} ms)`);
  const cdp = await context.newCDPSession(page);
  if (process.env.FOLIO_CPU_THROTTLE) await cdp.send('Emulation.setCPUThrottlingRate', { rate: +process.env.FOLIO_CPU_THROTTLE });
  // diagnostics: every renderer.next() call, when it settles, and each relocate
  await page.evaluate(() => {
    const log = window.__turnLog = [], t0 = performance.now(), T = () => Math.round(performance.now() - t0);
    const r = window.folioEpub.engine.view.renderer, next = r.next.bind(r);
    r.next = (...a) => { const id = log.length; log.push(`${T()} next#${id} p${r.page}`); const p = next(...a); Promise.resolve(p).then(() => log.push(`${T()} done#${id} p${r.page}`)); return p; };
    r.addEventListener('relocate', e => log.push(`${T()} reloc ${e.detail.reason} p${r.page}`));
  });
  const vw = IPHONE.viewport.width;
  let c = await cfiNow(page);
  const times = [];
  // 0.3.0 diagnosis of the old flake: entering this 600 KB / 253-image chapter relocates to the previous
  // section's trailing page at once, but foliate keeps navigation locked until the chapter has loaded (seconds
  // under load); turns made meanwhile were dropped, and the image check below looked at the OLD section. So we
  // wait for the engine to be idle. A turn that is ignored is retried once after 1 s and counted.
  let ignored = 0;
  await page.touchscreen.tap(vw - 15, 450);
  c = await expectTurn(page, c, 'enter chapter');
  const t1 = Date.now();
  // the turn relocates to the old section's trailing page first; the big chapter is still loading after that
  await page.waitForFunction(() => !window.folioEpub.engine.busy, null, { timeout: 60000 });
  console.log(`    chapter loaded ${Date.now() - t1} ms after the first relocate`);
  await page.waitForFunction(() => window.folioEpub.engine.view.renderer.getContents().every(({ doc }) => [...doc.images].every(i => i.complete)), null, { timeout: 30000 });
  console.log(`    chapter images loaded ${Date.now() - t1} ms after entering`);
  await page.waitForTimeout(500);
  c = await cfiNow(page);
  for (let i = 0; i < 20; i++) {
    const st = Date.now();
    const act = () => i % 3 === 2 ? swipe(page, cdp, vw * 0.8, vw * 0.2, 450) : page.touchscreen.tap(vw - 15, 450);
    await act();
    try { c = await expectTurn(page, c, `turn ${i + 1}`); }
    catch { ignored++; await page.waitForTimeout(1000); await act();
      try { c = await expectTurn(page, c, `turn ${i + 1} (retry)`); }
      catch (e) { console.log('DIAG', JSON.stringify(await page.evaluate(([x]) => { const el = document.elementFromPoint(x, 450); const r = window.folioEpub.engine.view.renderer; return { chrome: document.body.dataset.chrome, el: el?.tagName + '#' + el?.id + '.' + el?.className, page: r.page, pages: r.pages, start: r.start, size: r.size, log: window.__turnLog.slice(-12) }; }, [vw - 15]))); throw e; } }
    times.push(Date.now() - st - 400);
  }
  times.sort((a, b) => a - b);
  console.log(`    turns: median ${times[10]} ms, max ${times[19]} ms (excluding the 400 ms settle wait); ignored first attempts: ${ignored}/20`);
  // jump to print page 100 through the contents sheet
  await openContents(page);
  await page.fill('#page-input', '100');
  await page.click('#page-go');
  await page.waitForFunction(() => window.folioEpub.pageOnScreen('100'), null, { timeout: 10000 });
  const st = await page.getAttribute('#status', 'title');
  console.log('    after jump: ' + st + ' | ' + await page.textContent('#status'));
  assert.match(st, /lpp\. (\d+–)?100(–\d+)? no \d+/);
  await page.screenshot({ path: path.join(fixtures.DIR, 'real-page-100.png') });
  await openAa(page); await page.click('#hide-scans'); await closeAa(page);
  await page.waitForTimeout(1500);
  const hidden = await bookFrames(page).at(-1).evaluate(() => [document.querySelectorAll('img[data-folio-scan]').length, document.images.length]);
  console.log(`    hide scans: ${hidden[0]} of ${hidden[1]} images hidden`);
  assert.ok(hidden[0] > 100 && hidden[0] < hidden[1]);
  await openAa(page); await page.click('#hide-scans'); await closeAa(page);
  assert.deepEqual(csp, []);
  await context.close();
});

// ---------------------------------------------------------------- 0.7.0: audit fixes
const draftsNow = page => page.evaluate(async () => Object.values((await (await import('./js/db.js')).settings.get('noteDrafts')) ?? {}));
/** wait until the stored drafts satisfy fn (they are written ≤ 300 ms after typing) */
async function waitDraft(page, fn) {
  for (const t0 = Date.now(); Date.now() - t0 < 5000; await page.waitForTimeout(100)) if (fn(await draftsNow(page))) return;
  throw new Error('draft not stored: ' + JSON.stringify(await draftsNow(page)));
}
/** select the first characters of a paragraph in the book frame */
const selectPara = (page, id, len = 60) => frameEval(page, ({ id, len }) => {
  const p = document.getElementById(id), r = document.createRange();
  r.setStart(p.firstChild, 0); r.setEnd(p.firstChild, Math.min(len, p.firstChild.length));
  getSelection().removeAllRanges(); getSelection().addRange(r);
  return r.toString();
}, { id, len });

test('drafts (audio): text, tags and the −10 s time survive a reload; backdrop/Esc do not close; Atcelt asks; library card → Turpināt (no playback)', async () => {
  const { context, page } = await openAudiobook([fx.long]);
  const id = await page.evaluate(() => window.folioAudio.state.source.id);
  await page.evaluate(async () => (await import('./js/audio-engine.js')).seekAbs(40));
  await page.click('#play');
  await page.waitForFunction(() => !window.folioAudio.audio.paused);
  await page.click('#note');
  await page.waitForSelector('#note-sheet.open'); await page.waitForTimeout(300);
  const captured = Math.floor(await absNow(page));
  await page.click('#note-minus10');
  await page.fill('#note-text', 'Melnraksts par sistēmu');
  await page.click('#note-tags [data-tag="ideja"]');
  // a stray tap on the backdrop and Esc keep the sheet (it shakes)
  await page.mouse.click(196, 60);
  await page.waitForTimeout(300);
  assert.ok(await page.$('#note-sheet.open'), 'backdrop tap with text does not close');
  await page.keyboard.press('Escape'); await page.waitForTimeout(200);
  assert.ok(await page.$('#note-sheet.open'), 'Esc with text does not close');
  // Atcelt asks; "Turpināt rakstīt" keeps everything
  await page.click('#note-cancel');
  await page.waitForSelector('#confirm-sheet.open');
  assert.equal(await page.textContent('#confirm-sheet h3'), 'Atmest piezīmi?');
  assert.deepEqual(await page.$$eval('#confirm-sheet .sheet-actions button', b => b.map(x => x.textContent)), ['Atmest', 'Turpināt rakstīt']);
  await page.click('#confirm-cancel');
  await page.waitForFunction(() => !document.querySelector('#confirm-sheet.open'));
  assert.equal(await page.inputValue('#note-text'), 'Melnraksts par sistēmu');
  await waitDraft(page, d => d.length === 1 && d[0].comment === 'Melnraksts par sistēmu' && d[0].tags.includes('ideja'));
  const [d] = await draftsNow(page);
  assert.deepEqual([d.key, d.sourceId, d.kind, d.what, Math.round(d.abs), Math.round(d.absAtOpen)], [id, id, 'new', 'audio', captured - 10, captured]);
  // the app is killed (reload) with the sheet open
  await page.goto(BASE + '#/library'); await page.reload(); await ready(page);
  await page.waitForSelector('.draft-card');
  const card = (await page.textContent('.draft-card .draft-text')).replace(/\s+/g, ' ').trim();
  assert.equal(card, `Nepabeigta piezīme · long-90 · 00:00:${captured - 10} Melnraksts par sistēmu`);
  await noToast(page);
  await page.screenshot({ path: path.join(fixtures.DIR, 'draft-library.png') });
  await page.click('.draft-card [data-draft-go]'); await ready(page);
  await page.waitForSelector('#note-sheet.open'); await page.waitForTimeout(300);
  assert.equal(await page.inputValue('#note-text'), 'Melnraksts par sistēmu');
  assert.equal(await page.textContent('#note-time'), `00:00:${captured - 10}`, 'the adjusted time, not re-captured');
  assert.equal(await page.getAttribute('#note-tags [data-tag="ideja"]', 'aria-pressed'), 'true');
  await page.screenshot({ path: path.join(fixtures.DIR, 'draft-player-restored.png') });
  await page.click('#note-save');
  await page.waitForFunction(() => document.querySelector('#ncount').textContent === '1');
  await page.waitForTimeout(500);
  assert.ok(await page.evaluate(() => window.folioAudio.audio.paused), 'reopened from a draft: no playback after saving');
  const n = await page.evaluate(async id => (await (await import('./js/db.js')).annotations.bySource(id))[0], id);
  assert.deepEqual([n.comment, n.tags, Math.round(n.pos.t)], ['Melnraksts par sistēmu', ['ideja'], captured - 10]);
  assert.deepEqual(await draftsNow(page), [], 'saved → draft gone');
  // Atcelt → Atmest discards; an empty sheet closes on the backdrop as before
  await page.click('#note'); await page.waitForSelector('#note-sheet.open'); await page.waitForTimeout(300);
  await page.fill('#note-text', 'nevajag');
  await page.click('#note-cancel'); await page.waitForSelector('#confirm-sheet.open');
  await page.click('#confirm-ok');
  await page.waitForFunction(() => !document.querySelector('#note-sheet.open'));
  await page.waitForTimeout(400);
  assert.deepEqual(await draftsNow(page), []);
  await page.click('#note'); await page.waitForSelector('#note-sheet.open'); await page.waitForTimeout(300);
  await page.mouse.click(196, 60);
  await page.waitForFunction(() => !document.querySelector('#note-sheet.open'));
  // a draft left in the player is offered when the player opens again
  await page.click('#note'); await page.waitForSelector('#note-sheet.open'); await page.waitForTimeout(300);
  await page.fill('#note-text', 'vēlāk');
  await page.waitForTimeout(400);
  await page.goto(BASE + '#/audio/' + id); await page.reload(); await ready(page); // the plain route (no &draft=)
  await page.waitForSelector('.toast .toast-action');
  assert.match(await page.textContent('.toast .toast-text'), /^Nepabeigta piezīme · 00:00:\d\d$/);
  await page.click('.toast .toast-action');
  await page.waitForSelector('#note-sheet.open');
  assert.equal(await page.inputValue('#note-text'), 'vēlāk');
  await context.close();
});

test('drafts (EPUB): selection note restored with its CFI and quote after a reload; page note pencil (EPUB); edit draft from the notes screen', async () => {
  const { context, page } = await openIn('foliate', fx.prose);
  const id = await page.evaluate(() => window.folioEpub.bookId);
  const quote = await selectPara(page, 'c1p3');
  await page.waitForSelector('#sel-pill', { state: 'visible' });
  await page.click('#sel-note');
  await page.waitForSelector('#book-note-sheet.open'); await page.waitForTimeout(250);
  await page.fill('#bn-text', 'Atzīme par Netherfield');
  await page.click('#bn-tags [data-tag="citāts"]');
  await page.mouse.click(196, 40); await page.waitForTimeout(300);
  assert.ok(await page.$('#book-note-sheet.open'), 'backdrop tap with text does not close');
  await waitDraft(page, d => d.length === 1 && d[0].comment === 'Atzīme par Netherfield');
  const [d] = await draftsNow(page);
  assert.equal(d.what, 'selection'); assert.equal(d.quote, quote); assert.match(d.pos, /^epubcfi\(/); assert.equal(d.key, `${id}|${d.pos}`);
  // reload: the reader offers it (toast with "Turpināt"); no live selection is needed
  await page.reload(); await ready(page);
  await page.waitForSelector('.toast .toast-action');
  await page.click('.toast .toast-action');
  await page.waitForSelector('#book-note-sheet.open'); await page.waitForTimeout(250);
  assert.equal(await page.textContent('#bn-quote'), quote);
  assert.equal(await page.inputValue('#bn-text'), 'Atzīme par Netherfield');
  assert.equal(await page.getAttribute('#bn-tags [data-tag="citāts"]', 'aria-pressed'), 'true');
  await page.click('#bn-save');
  await page.waitForFunction(() => document.querySelector('#ncount').textContent === '1');
  const n = await page.evaluate(async id => (await (await import('./js/db.js')).annotations.bySource(id))[0], id);
  assert.deepEqual([n.pos, n.quote, n.comment, n.tags, n.type], [d.pos, quote, 'Atzīme par Netherfield', ['citāts'], 'note']);
  await page.waitForTimeout(400);
  assert.deepEqual(await draftsNow(page), []);
  // B3: "Piezīme lapai" pencil in the EPUB bar
  assert.ok(await page.isVisible('#page-note-btn'));
  await page.click('#page-note-btn');
  await page.waitForSelector('#book-note-sheet.open');
  assert.equal(await page.textContent('#book-note-sheet h3'), 'Piezīme lapai');
  await page.fill('#bn-text', 'Visa lapa');
  await page.click('#bn-save');
  await page.waitForFunction(() => document.querySelector('#ncount').textContent === '2');
  const pn = await page.evaluate(async id => (await (await import('./js/db.js')).annotations.bySource(id)).find(x => x.comment === 'Visa lapa'), id);
  assert.equal(pn.pos, await page.evaluate(() => window.folioEpub.location.cfi));
  // edit on the notes screen → reload → library card → Turpināt reopens the edit there; Atcelt → Atmest keeps the note
  await page.goto(BASE + '#/notes/' + id); await ready(page);
  await page.evaluate(id => { document.querySelector('.screen-notes').folioNoteActions(id); }, n.id);
  await page.waitForSelector('#action-sheet.open'); await page.click('#action-sheet button:has-text("Rediģēt")');
  await page.waitForSelector('#book-note-sheet.open');
  await page.fill('#bn-text', 'Pārrakstīts, bet nesaglabāts');
  await waitDraft(page, d => d.length === 1 && d[0].kind === 'edit');
  await page.goto(BASE + '#/library'); await page.reload(); await ready(page);
  await page.waitForSelector('.draft-card');
  assert.match(await page.textContent('.draft-card'), /Nepabeigta piezīme · Pride and Prejudice · /);
  await page.click('.draft-card [data-draft-go]'); await ready(page);
  assert.equal(await page.evaluate(() => location.hash.split('?')[0]), '#/notes/' + id);
  await page.waitForSelector('#book-note-sheet.open');
  assert.equal(await page.inputValue('#bn-text'), 'Pārrakstīts, bet nesaglabāts');
  await page.click('#bn-cancel'); await page.waitForSelector('#confirm-sheet.open'); await page.click('#confirm-ok');
  await page.waitForFunction(() => !document.querySelector('#book-note-sheet.open'));
  await page.waitForTimeout(300);
  assert.deepEqual(await draftsNow(page), []);
  assert.equal(await page.textContent(`[data-id="${n.id}"] .note-text`), 'Atzīme par Netherfield', 'the note itself is untouched');
  // library card "Atmest" asks, then forgets the draft
  await page.evaluate(async d => { const db = await import('./js/db.js'); await db.settings.set('noteDrafts', { [d.key]: { ...d, comment: 'pazudīs' } }); }, d);
  await page.goto(BASE + '#/library'); await ready(page);
  await page.click('.draft-card [data-draft-drop]');
  await page.waitForSelector('#confirm-sheet.open');
  assert.equal(await page.textContent('#confirm-sheet h3'), 'Atmest piezīmi?');
  await page.click('#confirm-ok');
  await page.waitForFunction(() => !document.querySelector('.draft-card'));
  assert.deepEqual(await draftsNow(page), []);
  await context.close();
});

test('undo delete: "Piezīme izdzēsta · Atsaukt" for 5 s on the notes screen and in the reader (highlight comes back)', async () => {
  const { context, page } = await openIn('foliate', fx.prose);
  const id = await page.evaluate(() => window.folioEpub.bookId);
  await selectPara(page, 'c1p1');
  await page.waitForSelector('#sel-pill', { state: 'visible' });
  await page.click('#sel-hl');
  await page.waitForFunction(() => document.querySelector('#ncount').textContent === '1');
  const [hl] = await page.evaluate(async id => (await (await import('./js/db.js')).annotations.bySource(id)), id);
  await noToast(page);
  // reader: tap on the highlight → Dzēst → Atsaukt
  await page.evaluate(cfi => { window.folioEpub.onAnnotation(cfi); }, hl.pos);
  await page.waitForSelector('#book-note-sheet.open');
  await page.click('#bn-delete');
  await page.waitForSelector('.toast .toast-action');
  assert.equal(await page.textContent('.toast .toast-text'), 'Piezīme izdzēsta');
  const b = await page.$eval('.toast .toast-action', e => { const r = e.getBoundingClientRect(); return { w: r.width, h: r.height, t: e.textContent, live: e.closest('.toast').getAttribute('aria-live') }; });
  assert.ok(b.w >= 44 && b.h >= 44, JSON.stringify(b)); assert.equal(b.t, 'Atsaukt'); assert.equal(b.live, 'polite');
  assert.equal(await page.textContent('#ncount'), '0');
  await page.waitForFunction(() => !document.querySelector('#book-note-sheet'));
  await page.screenshot({ path: path.join(fixtures.DIR, 'undo-toast.png') });
  await page.click('.toast .toast-action');
  await page.waitForFunction(() => document.querySelector('#ncount').textContent === '1');
  const back = await page.evaluate(async id => (await (await import('./js/db.js')).annotations.bySource(id, { deleted: true })), id);
  assert.deepEqual(back.map(n => [n.id, 'deleted' in n]), [[hl.id, false]]);
  assert.ok(await page.evaluate(() => window.folioEpub.notes.length === 1));
  // notes screen
  await page.goto(BASE + '#/notes/' + id); await ready(page);
  await page.evaluate(id => { document.querySelector('.screen-notes').folioNoteActions(id); }, hl.id);
  await page.waitForSelector('#action-sheet.open'); await page.click('#action-sheet button:has-text("Dzēst")');
  await page.waitForFunction(() => !document.querySelector('.note-card'));
  await page.waitForSelector('.toast .toast-action');
  await page.click('.toast .toast-action');
  await page.waitForSelector(`[data-id="${hl.id}"]`);
  // without Atsaukt the toast goes away after 5 s and the note stays deleted
  await page.evaluate(id => { document.querySelector('.screen-notes').folioNoteActions(id); }, hl.id);
  await page.waitForSelector('#action-sheet.open'); await page.click('#action-sheet button:has-text("Dzēst")');
  await page.waitForSelector('.toast .toast-action');
  const t0 = Date.now();
  await page.waitForFunction(() => !document.querySelector('.toast .toast-action'), null, { timeout: 9000 });
  assert.ok(Date.now() - t0 > 4000, 'shown about 5 s');
  assert.equal(await page.$(`[data-id="${hl.id}"]`), null);
  await context.close();
});

/** share stub that keeps every file of one share() call */
const stubShareAll = (page, how = 'ok') => page.evaluate(how => {
  window.__shares = [];
  navigator.canShare = () => how !== 'none';
  navigator.share = async d => {
    if (how === 'cancel') throw new DOMException('cancelled', 'AbortError');
    window.__shares.push(await Promise.all(d.files.map(async f => ({ name: f.name, type: f.type, text: await f.text() }))));
  };
}, how);

test('unexported notes: badges on tiles and the continue card, notes screen count, "Eksportēt visu jauno" shares all files in one call (cancel records nothing), removed books included', async () => {
  const { context, page } = await appPage(RIGA);
  await gotoApp(page);
  await addFiles(page, [fx.prose], 1);
  await addFiles(page, [fx.chBoth], 2);
  const ids = await page.evaluate(async () => {
    const { sources, annotations } = await import('./js/db.js');
    const all = await sources.all(), book = all.find(s => s.kind === 'ebook'), audio = all.find(s => s.kind === 'audiobook');
    await annotations.add({ id: 'u-b1', sourceId: book.id, type: 'note', pos: 'epubcfi(/6/4!/4/2)', quote: 'Q', comment: 'Pirmā', chapter: 'Chapter 1' });
    await annotations.add({ id: 'u-b2', sourceId: book.id, type: 'highlight', pos: 'epubcfi(/6/4!/4/4)', quote: 'Q2', comment: '', chapter: 'Chapter 1' });
    await annotations.add({ id: 'u-a1', sourceId: audio.id, type: 'note', pos: { file: 0, t: 3 }, comment: 'Audio' });
    await sources.touch(book.id);
    return { book: book.id, audio: audio.id };
  });
  await page.reload(); await ready(page);
  const badge = id => page.$eval(`.tile[data-id="${id}"]`, t => [t.querySelector('.new-badge')?.textContent ?? null, t.getAttribute('aria-label')]);
  assert.deepEqual(await badge(ids.book), ['2 jaunas', 'Pride and Prejudice, Jane Austen, 2 jaunas piezīmes']);
  assert.equal((await badge(ids.audio))[0], '1 jauna');
  assert.equal(await page.getAttribute(`.tile[data-id="${ids.audio}"] .new-badge`, 'aria-label'), '1 jauna piezīme, nav eksportēta');
  assert.equal(await page.textContent('#continue .new-badge'), '2 jaunas');
  assert.equal(await page.textContent('#unexported-row span'), '3 piezīmes nav eksportētas');
  await noToast(page);
  await page.screenshot({ path: path.join(fixtures.DIR, 'library-unexported.png') });
  // cancel: nothing is recorded
  await stubShareAll(page, 'cancel');
  await page.click('#export-all');
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(async () => (await (await import('./js/db.js')).sources.all()).filter(s => s.lastExportedAt).length), 0);
  assert.ok(await page.$('#unexported-row'));
  // share: both files in ONE call, then lastExportedAt for each
  await stubShareAll(page);
  await page.click('#export-all');
  await page.waitForFunction(() => window.__shares.length === 1);
  const files = await page.evaluate(() => window.__shares[0]);
  assert.deepEqual(files.map(f => [f.name, f.type]).sort(), [['Jane Austen – Pride and Prejudice.md', 'text/markdown'], [files.find(f => f.text.includes('kind: audiobook')).name, 'text/markdown']].sort());
  assert.match(files.find(f => f.text.includes('kind: ebook')).text, /Pirmā/);
  await page.waitForFunction(() => !document.querySelector('#unexported-row'));
  assert.equal(await page.$('.tile .new-badge'), null);
  const exp = await page.evaluate(async () => (await (await import('./js/db.js')).sources.all()).map(s => [s.kind, !!s.lastExportedAt, s.obsidianPath]));
  assert.deepEqual(exp.map(x => x[1]), [true, true]);
  // an edit and a deletion after the export count again; the notes screen says so
  await page.evaluate(async () => { const { annotations } = await import('./js/db.js'); await new Promise(r => setTimeout(r, 20)); await annotations.update('u-b1', { comment: 'Pirmā (labota)' }); await annotations.remove('u-b2'); });
  await page.reload(); await ready(page);
  assert.equal((await badge(ids.book))[0], '2 jaunas');
  assert.equal(await page.textContent('#unexported-row span'), '2 piezīmes nav eksportētas');
  await gotoApp(page, '#/notes/' + ids.book);
  assert.match(await page.textContent('#export-note'), /^2 neeksportētas piezīmes · Eksportēts: šodien \d\d:\d\d$/);
  await noToast(page);
  await page.screenshot({ path: path.join(fixtures.DIR, 'notes-unexported.png') });
  // a removed book with kept notes is still exported
  await page.evaluate(async () => { const { annotations } = await import('./js/db.js'); await annotations.add({ id: 'u-a2', sourceId: (await (await import('./js/db.js')).sources.all()).find(s => s.kind === 'audiobook').id, type: 'note', pos: { file: 0, t: 5 }, comment: 'Vēl viena' }); });
  await page.evaluate(async id => (await import('./js/import.js')).deleteSource(id, { keepNotes: true }), ids.audio);
  await gotoApp(page, '#/library');
  assert.equal(await page.textContent('#unexported-row span'), '3 piezīmes nav eksportētas');
  // no file sharing → one download per file
  await stubShareAll(page, 'none');
  const dls = [];
  page.on('download', d => dls.push(d.suggestedFilename()));
  await page.click('#export-all');
  await page.waitForFunction(() => !document.querySelector('#unexported-row'), null, { timeout: 8000 });
  assert.equal(dls.length, 2, dls.join());
  assert.ok(await page.evaluate(async id => !!(await (await import('./js/db.js')).sources.get(id)).lastExportedAt, ids.audio), 'the removed book is marked too');
  await context.close();
});

test('deep link to a book that is not on this device: Latvian explanation, the place from the link, "Uz bibliotēku"', async () => {
  const { context, page } = await appPage();
  await gotoApp(page, '#/book/s-nav-te?page=12&l=lpp.%2012&s=Mana%20gr%C4%81mata');
  await page.waitForSelector('#error-state');
  assert.equal(await page.getAttribute('#error-state', 'data-code'), 'nosource');
  assert.equal(await page.textContent('#error-state h2'), 'Šīs grāmatas nav šajā ierīcē');
  assert.match(await page.textContent('#error-state p'), /Folio citā ierīcē.*pārlūkā, nevis instalētajā lietotnē/);
  assert.deepEqual(await page.$$eval('#error-place > *', e => e.map(x => x.textContent)), ['Mana grāmata', 'lpp. 12']);
  assert.equal(await page.getAttribute('#error-state a.btn.primary', 'href'), '#/library');
  await noToast(page);
  await page.screenshot({ path: path.join(fixtures.DIR, 'deeplink-elsewhere.png') });
  assert.deepEqual(await a11yAudit(page), []);
  const place = async h => { await gotoApp(page, h); await page.waitForSelector('#error-place'); return page.$$eval('#error-place > *', e => e.map(x => x.textContent)); };
  assert.deepEqual(await place('#/audio/s-x?at=1:3723.50'), ['2. fails · 01:02:03']);
  assert.deepEqual(await place('#/audio/s-x?at=1:3723.50&l=01%3A23%3A45&s=Audio'), ['Audio', '01:23:45']);
  assert.deepEqual(await place('#/book/s-x?at=epubcfi(%2F6%2F4!%2F4)'), ['vieta grāmatā']);
  assert.deepEqual(await place('#/book/s-x?page=7'), ['lpp. 7']);
  await context.close();
});

test('toasts queue (≥ 2.2 s each, max 3 waiting, no duplicates); unsupported files go to the import card; settings texts; sleep text without volume control', async () => {
  const { context, page } = await appPage();
  await gotoApp(page);
  const txt = path.join(fixtures.DIR, 'piezimes.txt');
  fs.writeFileSync(txt, 'nav grāmata');
  await page.setInputFiles('#add-input', [txt]);
  await page.waitForSelector('#import-skipped');
  assert.match(await page.textContent('#import-skipped'), /Neatbalstīts formāts[\s\S]*piezimes\.txt/);
  assert.equal(await page.$('.toast:not([hidden])'), null, 'no toast for it');
  await page.click('#import-skipped-close');
  await page.waitForFunction(() => !document.querySelector('#import-skipped'));
  const seen = await page.evaluate(async () => {
    const { toast } = await import('./js/ui.js');
    const text = () => document.querySelector('.toast:not([hidden]) .toast-text')?.textContent ?? null;
    for (const m of ['A', 'B', 'C', 'C', 'D', 'E']) toast(m);
    const out = [text()];
    for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 2300)); out.push(text()); }
    return out;
  });
  assert.deepEqual(seen, ['A', 'C', 'D', 'E', null], 'B was the oldest waiting when a 4th arrived; C only once');
  await gotoApp(page, '#/settings');
  const foot = await page.$$eval('.group-foot', f => f.map(x => x.textContent));
  assert.ok(foot.includes('Tālākā vieta tiek fiksēta, kad no vienas vietas bez pārtīšanas noklausīts vismaz tik ilgi.'));
  assert.ok(foot.some(t => t.startsWith('Mapes: 50_Lasisana/Gramatas, 50_Lasisana/Audiogramatas, 50_Lasisana/PDF, 50_Lasisana/Video.')));
  await context.close();
  // sleep timer: where the page cannot set the volume (iOS), no fade is promised
  for (const [ios, want] of [[false, /^Pēdējās 10 sekundes skaņa pakāpeniski apklust\. Pauze taimeri neatceļ\.$/], [true, /^Atskaņošana apstāsies bez pakāpeniskas apklušanas\. Pauze taimeri neatceļ\.$/]]) {
    const init = ios ? () => { Object.defineProperty(HTMLMediaElement.prototype, 'volume', { get() { return 1; }, set() {}, configurable: true }); } : null;
    const { context: c2, page: p2 } = await openAudiobook([fx.a1], { init });
    await p2.click('#sleep'); await p2.waitForSelector('#sleep-sheet.open');
    assert.match(await p2.textContent('#sleep-foot'), want);
    await c2.close();
  }
});

test('library search: typing keeps the same input element and focus; only the results are redrawn', async () => {
  const { context, page } = await appPage();
  await gotoApp(page);
  await addFiles(page, [fx.prose], 1);
  await addFiles(page, [fx.chBoth], 2);
  await page.evaluate(() => { window.__search = document.querySelector('#search'); window.__head = document.querySelector('.segmented'); });
  await page.click('#search');
  await page.keyboard.type('pride', { delay: 30 });
  assert.ok(await page.evaluate(() => document.querySelector('#search') === window.__search && document.activeElement === window.__search), 'same input, still focused');
  assert.equal(await page.inputValue('#search'), 'pride');
  assert.equal(await page.textContent('#count'), 'Visi avoti · 1');
  await page.keyboard.press('Backspace');
  assert.equal(await page.evaluate(() => [document.querySelector('#search').selectionStart, document.activeElement.id].join()), '4,search');
  await page.click('[data-filter="audio"]');
  assert.ok(await page.evaluate(() => document.querySelector('#search') === window.__search && document.querySelector('.segmented') === window.__head));
  assert.equal(await page.getAttribute('[data-filter="audio"]', 'aria-pressed'), 'true');
  assert.equal(await page.textContent('#count'), 'Audio · 0');
  await page.click('[data-filter="all"]');
  await page.fill('#search', '');
  assert.equal(await page.textContent('#count'), 'Visi avoti · 2');
  await context.close();
});

// ---------------------------------------------------------------- 0.6.1: YouTube prototype (lab, step Y0)
// YouTube is stubbed: the embed page, iframe_api, oEmbed and thumbnails are served from tests/yt by routes,
// so the lab pages (and their own CSP) are exercised without the network.
const YT_FAKE_PLAYER = fs.readFileSync(path.join(__dirname, 'yt/fake-player.html'), 'utf8');
const YT_FAKE_API = fs.readFileSync(path.join(__dirname, 'yt/fake-iframe-api.js'), 'utf8');
async function ytPage({ mode = 'A', v = '', extra = {}, oembed = 'ok' } = {}) {
  const context = await browser.newContext({ ...IPHONE, serviceWorkers: 'block', ...extra });
  const seen = [];
  await context.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, route => {
    const url = route.request().url(); seen.push(url);
    if (url.startsWith('https://www.youtube-nocookie.com/embed/')) return route.fulfill({ contentType: 'text/html', body: YT_FAKE_PLAYER });
    if (url === 'https://www.youtube.com/iframe_api') return route.fulfill({ contentType: 'text/javascript', body: YT_FAKE_API });
    if (url.startsWith('https://www.youtube.com/oembed')) {
      if (oembed === 'fail') return route.abort('failed'); // what a CORS refusal looks like to the page: TypeError
      const id = new URL(new URL(url).searchParams.get('url')).searchParams.get('v');
      return route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ title: 'oEmbed nosaukums ' + id, author_name: 'oEmbed kanāls' }) });
    }
    if (url.startsWith('https://i.ytimg.com/')) return route.fulfill({ contentType: 'image/png', body: fs.readFileSync(path.join(ROOT, 'icons/icon-192.png')) });
    return route.abort();
  });
  const page = await context.newPage();
  const csp = [], errors = [];
  page.on('console', m => { if (/Content Security Policy|Refused to/.test(m.text())) csp.push(m.text()); });
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(BASE + `lab/${mode === 'B' ? 'youtube-api' : 'youtube'}.html${v ? '?v=' + encodeURIComponent(v) : ''}`);
  return { context, page, csp, errors, seen };
}
const ytFrame = page => page.frames().find(f => f.url().startsWith('https://www.youtube-nocookie.com/embed/'));
// ready = the player said onReady and the readout (refreshed every 100 ms) shows its title
const ytReady = page => page.waitForFunction(() => document.body.dataset.ytReady === '1' && document.querySelector('#ro-title').textContent === window.ytLab.st.title && window.ytLab.st.title, null, { timeout: 10000 });
const ytSt = page => page.evaluate(() => { const s = window.ytLab.st; return { t: s.currentTime, est: s.estimate(), d: s.duration, state: s.playerState, rate: s.playbackRate, title: s.title, total: s.total, error: s.error, flags: s.flags.slice() }; });
const ytWait = (page, fn, arg, ms = 8000) => page.waitForFunction(new Function('a', `const s = window.ytLab.st; return (${fn})(s, a);`), arg, { timeout: ms });

test('YouTube lab: link parsing (watch, youtu.be, shorts, live, embed, t=/start= formats)', async () => {
  const { context, page } = await ytPage();
  const r = await page.evaluate(() => {
    const p = window.ytLab.parseYouTube, t = window.ytLab.parseTime;
    const cases = [
      'https://www.youtube.com/watch?v=M7lc1UVf-VE', 'https://m.youtube.com/watch?feature=share&v=M7lc1UVf-VE&t=90',
      'https://youtu.be/M7lc1UVf-VE?t=1m30s', 'youtu.be/M7lc1UVf-VE?si=abc&t=1h2m3s', 'https://www.youtube.com/shorts/abcDEF12345',
      'https://www.youtube.com/live/abcDEF12345?si=x', 'https://www.youtube-nocookie.com/embed/abcDEF12345?start=45',
      'https://www.youtube.com/embed/abcDEF12345?start=45&rel=0', 'https://music.youtube.com/watch?v=abcDEF12345&t=30s',
      'https://www.youtube.com/watch?v=abcDEF12345#t=2m', 'abcDEF12345', ' https://youtu.be/abcDEF12345 ',
      'https://example.com/watch?v=abcDEF12345', 'https://www.youtube.com/watch?v=short', 'nav saite', '',
    ];
    return { parsed: cases.map(c => p(c)), times: ['90', '90s', '1m30s', '1h2m3s', '2m', '1:30', '1:02:03', 'x', ''].map(t),
      clock: [0, 5.04, 90, 3723.46, null].map(window.ytLab.fmtClock) };
  });
  assert.deepEqual(r.parsed, [
    { id: 'M7lc1UVf-VE', start: 0 }, { id: 'M7lc1UVf-VE', start: 90 }, { id: 'M7lc1UVf-VE', start: 90 }, { id: 'M7lc1UVf-VE', start: 3723 },
    { id: 'abcDEF12345', start: 0 }, { id: 'abcDEF12345', start: 0 }, { id: 'abcDEF12345', start: 45 }, { id: 'abcDEF12345', start: 45 },
    { id: 'abcDEF12345', start: 30 }, { id: 'abcDEF12345', start: 120 }, { id: 'abcDEF12345', start: 0 }, { id: 'abcDEF12345', start: 0 },
    null, null, null, null,
  ]);
  assert.deepEqual(r.times, [90, 90, 90, 3723, 120, 90, 3723, null, null]);
  assert.deepEqual(r.clock, ['00:00:00.0', '00:00:05.0', '00:01:30.0', '01:02:03.5', '—']);
  // the prefilled link works at once, and the parsed id/start are shown
  assert.equal(await page.inputValue('#yt-url'), 'https://www.youtube.com/watch?v=M7lc1UVf-VE&t=30');
  assert.equal(await page.textContent('#yt-parsed'), 'ID: M7lc1UVf-VE · sākums: 30 s (00:00:30.0)');
  await page.fill('#yt-url', 'https://example.com/x');
  assert.equal(await page.textContent('#yt-parsed'), 'Saiti nevar atpazīt');
  await context.close();
});

test('YouTube lab A: postMessage driver (listening retry, readout, controls, paste, notes, oEmbed, ad log), strict CSP', async () => {
  const { context, page, csp, errors, seen } = await ytPage({ extra: { permissions: ['clipboard-read', 'clipboard-write'] } });
  await ytReady(page);
  // the fake ignores the first two "listening" messages: the page has to repeat it; iframe URL as specified
  const frame = ytFrame(page);
  const got = await frame.evaluate(() => window.__got.map(d => d.event + (d.func ? ':' + d.func + ':' + d.args : '')));
  assert.deepEqual(got.slice(0, 3), ['listening', 'listening', 'listening']);
  assert.ok(got.includes('command:addEventListener:onStateChange'), got.join());
  const src = new URL(frame.url());
  assert.equal(src.pathname, '/embed/M7lc1UVf-VE');
  assert.deepEqual(Object.fromEntries(src.searchParams), { enablejsapi: '1', playsinline: '1', origin: new URL(BASE).origin, rel: '0', start: '30' });
  assert.equal(await page.textContent('#ro-title'), 'Testa video M7lc1UVf-VE');
  assert.equal(await page.textContent('#ro-author'), 'Testa kanāls');
  assert.equal(await page.textContent('#ro-duration'), '00:10:00.0');
  assert.equal(await page.textContent('#ro-time'), '00:00:30.0');
  // no YouTube script on mode-A pages
  assert.deepEqual(await page.$$eval('script', s => s.map(x => x.src).filter(x => !x.startsWith(location.origin))), []);
  // play: time runs, messages are counted
  await page.click('#yt-play');
  await ytWait(page, s => s.playerState === 1 && s.currentTime > 31);
  assert.equal(await page.textContent('#yt-play'), 'Pauze');
  assert.match(await page.textContent('#ro-state'), /^atskaņo \(1\)$/);
  assert.match(await page.textContent('#ro-mps'), /^[1-9]\d* \/s \(kopā \d+\)$/);
  assert.match(await page.textContent('#ro-since'), /^0\.\d s$/);
  // −15 / +30 / start / rate
  let s = await ytSt(page);
  await page.click('#yt-fwd');
  await ytWait(page, (s, t) => s.currentTime > t + 25, s.t);
  s = await ytSt(page);
  await page.click('#yt-back');
  await ytWait(page, (s, t) => s.currentTime < t - 10, s.t);
  await page.click('[data-rate="1.5"]');
  await page.waitForFunction(() => document.querySelector('#ro-rate').textContent === '1,5×');
  assert.equal(await page.getAttribute('[data-rate="1.5"]', 'class'), 'on');
  await page.click('[data-rate="1"]');
  await ytWait(page, s => s.playbackRate === 1);
  await page.click('#yt-start');
  await ytWait(page, s => s.currentTime < 31.5);
  // note: pause, sheet, time at tap and 1 s after pause, save → plays again
  await ytWait(page, s => s.currentTime > 32);
  await page.click('#yt-note');
  await page.waitForSelector('#sheet.open');
  await ytWait(page, s => s.playerState === 2);
  await page.fill('#sheet-text', 'Svarīga vieta');
  await page.waitForTimeout(1100);
  await page.click('#sheet-save');
  await ytWait(page, s => s.playerState === 1);
  const notes = await page.evaluate(() => JSON.parse(localStorage.getItem('folio-lab-yt-notes')));
  assert.equal(notes.length, 1);
  const n = notes[0];
  assert.equal(n.text, 'Svarīga vieta'); assert.equal(n.video, 'M7lc1UVf-VE'); assert.equal(n.mode, 'A');
  assert.ok(Math.abs(n.after - n.tapEst) <= 1 && Math.abs(n.t - n.after) < 0.01, JSON.stringify(n));
  assert.match(await page.textContent('#yt-notes li'), /Svarīga vieta[\s\S]*piesitot \d\d:\d\d:\d\d\.\d \(aprēķins [\d:.]+\) · 1 s pēc pauzes [\d:.]+ · starpība -?\d+\.\d s · A/);
  // tap the note → seek there and play
  await page.click('#yt-fwd');
  await ytWait(page, (s, t) => s.currentTime > t + 20, n.t);
  await page.click('#yt-notes li .grow');
  await ytWait(page, (s, t) => s.playerState === 1 && Math.abs(s.currentTime - t) < 1, n.t);
  // metadata: player and oEmbed (CORS allowed by the stub), thumbnail from i.ytimg.com
  await page.click('#yt-meta-btn-player');
  assert.equal(await page.textContent('#yt-meta-player'), 'Testa video M7lc1UVf-VE — Testa kanāls');
  await page.click('#yt-meta-btn-oembed');
  await page.waitForFunction(() => /oEmbed nosaukums M7lc1UVf-VE — oEmbed kanāls \(\d+ ms\)/.test(document.querySelector('#yt-meta-oembed').textContent));
  assert.ok(await page.$eval('#yt-thumb', i => i.complete && i.naturalWidth > 0));
  assert.ok(seen.some(u => u.startsWith('https://i.ytimg.com/vi/M7lc1UVf-VE/')));
  // log: collapsible, last 30 events, copy
  await page.click('#yt-log-box summary');
  await page.waitForTimeout(200);
  const log = (await page.textContent('#yt-log')).split('\n');
  assert.ok(log.length <= 30 && log.some(l => /infoDelivery currentTime=/.test(l)), log.join('\n'));
  await page.click('#yt-copy');
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(clip, /^Folio YouTube prototips, režīms A[\s\S]*Pēdējie 30 notikumi:\n/);
  // "Ielīmēt saiti" reads the clipboard and opens the video
  await page.evaluate(() => navigator.clipboard.writeText('https://youtu.be/abcDEF12345?t=1m5s'));
  await page.click('#yt-paste');
  await page.waitForFunction(() => window.ytLab.st.video?.id === 'abcDEF12345' && document.body.dataset.ytReady === '1');
  assert.equal(await page.textContent('#yt-parsed'), 'ID: abcDEF12345 · sākums: 65 s (00:01:05.0)');
  await page.waitForFunction(() => document.querySelector('#ro-time').textContent === '00:01:05.0');
  assert.equal(await page.$$eval('#yt-notes li', l => l.length), 0); // notes are per video
  assert.equal(await page.getAttribute('#other-mode', 'href'), 'youtube-api.html?v=' + encodeURIComponent('https://youtu.be/abcDEF12345?t=1m5s'));
  // ad awareness: duration and time jump in the first seconds → flagged in the log
  await page.fill('#yt-url', 'https://www.youtube.com/watch?v=adsvideo001');
  await page.click('#yt-open');
  await ytReady(page);
  await page.click('#yt-play');
  await ytWait(page, s => s.flags.length >= 2, null, 12000);
  const flags = (await ytSt(page)).flags.join('\n');
  assert.match(flags, /ilgums mainījās 00:00:15\.0 → 00:10:00\.0 \(reklāma\?\)/);
  assert.match(flags, /laiks atlēca atpakaļ/);
  assert.match(await page.textContent('#yt-flags'), /^Pazīmes: [1-9]/);
  await page.click('#yt-play');
  await page.screenshot({ path: path.join(fixtures.DIR, 'yt-a.png'), fullPage: true });
  assert.deepEqual(csp, []); assert.deepEqual(errors, []);
  await context.close();
});

test('YouTube lab: error codes in Latvian, clipboard fallback, oEmbed failure text', async () => {
  const { context, page, csp } = await ytPage({ v: 'https://youtu.be/blockedvid0', oembed: 'fail' });
  await page.waitForSelector('#yt-error:not([hidden])');
  assert.equal(await page.textContent('#yt-error'), '150 – īpašnieks aizliedzis iegulšanu (embedding forbidden) – vai YouTube atteica atskaņot šai ierīcei/tīklam');
  await page.waitForFunction(() => document.querySelector('#ro-error').textContent === '150 – īpašnieks aizliedzis iegulšanu (embedding forbidden) – vai YouTube atteica atskaņot šai ierīcei/tīklam');
  assert.deepEqual(await page.evaluate(() => [2, 5, 100, 101, 153, 7].map(window.ytLab.errorText)), [
    '2 – nederīgs parametrs (nepareizs video ID)', '5 – HTML5 atskaņotāja kļūda (šo video nevar atskaņot šeit)',
    '100 – video nav atrasts (izdzēsts vai privāts)', '101 – īpašnieks aizliedzis iegulšanu (embedding forbidden)',
    '153 – atskaņotāja konfigurācijas kļūda (trūkst Referer / origin)', '7 – nezināma kļūda']);
  // no clipboard permission → the field gets focus and a hint
  await page.click('#yt-paste');
  await page.waitForSelector('.toast:not([hidden])');
  assert.match(await page.textContent('.toast'), /Ielīmē saiti laukā pats/);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'yt-url');
  await page.click('#yt-meta-btn-oembed');
  await page.waitForFunction(() => /^Kļūda: /.test(document.querySelector('#yt-meta-oembed').textContent));
  assert.match(await page.textContent('#yt-meta-oembed'), /^Kļūda: TypeError: .+ \(CORS vai CSP/);
  await page.screenshot({ path: path.join(fixtures.DIR, 'yt-error.png') });
  assert.ok(csp.every(m => !/script-src/.test(m)), csp.join('\n'));
  await context.close();
});

test('YouTube lab B: official-API page uses the same UI through YT.Player; mode A page blocks iframe_api', async () => {
  const { context, page, csp, errors } = await ytPage({ mode: 'B', v: 'https://youtu.be/abcDEF12345?t=10' });
  await ytReady(page);
  assert.ok(await page.evaluate(() => window.YT?.fake === true));
  assert.equal(await page.textContent('#ro-title'), 'Testa video abcDEF12345');
  await page.click('#yt-play');
  await ytWait(page, s => s.playerState === 1 && s.currentTime > 11);
  assert.match(await page.textContent('#ro-mps'), /^[1-9]\d* \/s/); // raw widget messages are counted in mode B too
  await page.click('[data-rate="2"]');
  await ytWait(page, s => s.playbackRate === 2);
  await page.click('#yt-note');
  await page.waitForSelector('#sheet.open');
  await page.fill('#sheet-text', 'B piezīme');
  await page.click('#sheet-save');
  await page.waitForSelector('#yt-notes li');
  assert.match(await page.textContent('#yt-notes li'), /B piezīme[\s\S]* · B\s+✕$/);
  assert.equal(await page.getAttribute('#other-mode', 'href'), 'youtube.html?v=' + encodeURIComponent('https://youtu.be/abcDEF12345?t=10'));
  await page.click('#yt-play');
  await page.screenshot({ path: path.join(fixtures.DIR, 'yt-b.png') });
  assert.deepEqual(csp, []); assert.deepEqual(errors, []);
  // the mode-A page's CSP refuses YouTube's script even if something tried to load it
  await page.click('#other-mode');
  await page.waitForURL(/lab\/youtube\.html\?v=/);
  await ytReady(page);
  const blocked = await page.evaluate(() => new Promise(r => { const s = document.createElement('script'); s.src = 'https://www.youtube.com/iframe_api'; s.onload = () => r('loaded'); s.onerror = () => r('blocked'); document.head.append(s); }));
  assert.equal(blocked, 'blocked');
  assert.ok(csp.some(m => /iframe_api/.test(m)));
  await context.close();
});

test('YouTube lab: landscape layout side by side, portrait stacked, linked from the lab index', async () => {
  const { context, page } = await ytPage({ extra: { viewport: { width: 852, height: 393 } } });
  await ytReady(page);
  const box = sel => page.$eval(sel, e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width }; });
  let l = await box('.yt-left'), r = await box('.yt-right');
  assert.ok(r.x >= l.x + l.w && Math.abs(r.y - l.y) < 40, JSON.stringify({ l, r }));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  // scrolled to the player, video + all controls fit on the short landscape screen
  await page.evaluate(() => scrollTo(0, document.querySelector('.yt-layout').offsetTop - 52));
  await page.waitForTimeout(150);
  const note = await page.$eval('#yt-note', e => e.getBoundingClientRect().bottom);
  assert.ok(note <= 393, 'note button visible in landscape: ' + note);
  assert.ok((await box('.yt-frame')).w >= 240);
  await page.screenshot({ path: path.join(fixtures.DIR, 'yt-landscape.png') });
  await page.setViewportSize({ width: 393, height: 852 });
  l = await box('.yt-left'); r = await box('.yt-right');
  assert.ok(r.y > l.y && Math.abs(r.x - l.x) < 2, JSON.stringify({ l, r }));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.goto(BASE + 'lab/index.html');
  await page.click('a[href="youtube.html"]');
  await ytReady(page);
  assert.equal(await page.title(), 'Folio – YouTube (A)');
  await context.close();
});

// ---------------------------------------------------------------- runner
(async () => {
  const filter = process.argv[2];
  fx = await fixtures.make();
  const server = createServer(ROOT, { swSuffix: () => swSuffix });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = `http://localhost:${server.address().port}/`;
  // a UTF-8 locale: without it Chromium on Linux renames downloads with non-ASCII names ("Autors – …") to "download"
  const env = /utf-?8/i.test(process.env.LC_ALL || process.env.LANG || '') ? process.env : { ...process.env, LANG: 'C.UTF-8' };
  browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'], env });
  let pass = 0, fail = 0, skip = 0;
  for (const t of tests) {
    if (filter && !t.name.includes(filter)) continue;
    const t0 = Date.now();
    try {
      const r = await t.fn();
      if (r === 'skip') { skip++; console.log(`SKIP ${t.name}`); continue; }
      pass++; console.log(`PASS ${t.name} (${Date.now() - t0} ms)`);
    } catch (e) {
      fail++; console.log(`FAIL ${t.name}\n    ${e.stack.split('\n').filter(l => !/^\s*$/.test(l)).slice(0, 6).join('\n    ')}`);
    }
  }
  console.log(`\n${pass} passed, ${fail} failed, ${skip} skipped`);
  await browser.close();
  server.close();
  process.exit(fail ? 1 : 0);
})();
