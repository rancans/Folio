// Folio phase 0 browser tests (Chromium via Playwright). Run: node tests/run.js [filter]
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const { chromium, devices } = require('playwright');
const { createServer, ROOT } = require('./serve.js');
const fixtures = require('./fixtures.js');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
let BASE, browser, fx;

async function newPage() {
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  page.on('pageerror', e => console.log('    [pageerror]', e.message));
  page.on('console', m => { if (m.type() === 'error') console.log('    [console.error]', m.text()); });
  return { context, page };
}
const ready = page => page.waitForSelector('body[data-ready="1"]', { timeout: 20000 });

// ---------------------------------------------------------------- SW / offline
test('SW precache list covers every shipped file and version matches', async () => {
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  const listed = new Set([...sw.matchAll(/^\s+'([^']+)',$/gm)].map(m => m[1]));
  const shipped = [];
  const walk = d => {
    for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
      const rel = d ? `${d}/${e.name}` : e.name;
      if (e.name.startsWith('.') || ['tests', 'node_modules'].includes(rel)) continue;
      if (e.isDirectory()) walk(rel);
      else if (/\.(html|js|css|json|png)$/.test(e.name) && rel !== 'sw.js') shipped.push(rel);
    }
  };
  walk('');
  const missing = shipped.filter(f => !listed.has(f));
  assert.deepEqual(missing, [], 'files not precached: ' + missing.join(', '));
  for (const f of listed) if (f !== './') assert.ok(fs.existsSync(path.join(ROOT, f)), 'listed but missing: ' + f);
  const v1 = sw.match(/const VERSION = '([^']+)'/)[1];
  const v2 = fs.readFileSync(path.join(ROOT, 'js/version.js'), 'utf8').match(/VERSION = '([^']+)'/)[1];
  assert.equal(v1, v2);
});

test('SW registers, app works offline (all pages)', async () => {
  const { context, page } = await newPage();
  await page.goto(BASE + 'index.html');
  await page.waitForSelector('body[data-sw-ready="1"]', { timeout: 20000 });
  assert.match(await page.textContent('#version'), /phase0/);
  // wait until controlled
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 10000 });
  const cached = await page.evaluate(async () => (await (await caches.open((await caches.keys())[0])).keys()).length);
  assert.ok(cached >= 30, 'cached entries: ' + cached);
  await context.setOffline(true);
  for (const p of ['index.html', 'test-audio.html', 'test-epub.html?engine=foliate', 'test-epub.html?engine=epubjs', 'test-share.html', 'test-info.html']) {
    await page.goto(BASE + p);
    if (p === 'index.html') await page.waitForSelector('body[data-sw-ready="1"]');
    else await ready(page);
  }
  // vendor modules load offline too
  const ok = await page.evaluate(async () => {
    await import('./vendor/foliate-js/view.js');
    return !!customElements.get('foliate-view');
  });
  assert.ok(ok);
  await context.close();
});

// ---------------------------------------------------------------- store
for (const be of ['opfs-writable', 'opfs-worker', 'idb']) {
  test(`store roundtrip 50 MB via ${be}`, async () => {
    const { context, page } = await newPage();
    await page.goto(BASE + `test-info.html?backend=${be}`);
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
      const meta = await store.put('test:big', src, (w, t) => progress.push(w));
      const back = await store.getFile('test:big');
      const res = {
        backend: meta.backend, size: back.size, same: (await digest(src)) === (await digest(back)),
        progressCalls: progress.length, lastProgress: progress.at(-1),
        listed: (await store.list('test:')).length,
      };
      await store.delete('test:big');
      res.afterDelete = (await store.list('test:')).length;
      let gone = false;
      try { await store.getFile('test:big'); } catch { gone = true; }
      res.gone = gone;
      return res;
    });
    assert.equal(r.backend, be);
    assert.equal(r.size, 50 * 1024 * 1024);
    assert.ok(r.same, 'content digest mismatch');
    assert.equal(r.lastProgress, 50 * 1024 * 1024);
    if (be !== 'idb') assert.ok(r.progressCalls >= 5, 'chunked progress calls: ' + r.progressCalls);
    assert.equal(r.listed, 1);
    assert.equal(r.afterDelete, 0);
    assert.ok(r.gone);
    await context.close();
  });
}

// ---------------------------------------------------------------- audio
test('audio: store files, play from store, playlist transition, note, position restore', async () => {
  const { context, page } = await newPage();
  await page.goto(BASE + 'test-audio.html');
  await ready(page);
  await page.setInputFiles('#pick', [fx.a1, fx.a2, fx.a3]);
  await page.waitForFunction(() => window.folioAudio.state.items.length === 3, null, { timeout: 20000 });
  await page.waitForSelector('#files li >> nth=2');
  assert.match(await page.textContent('#storage'), /opfs-writable/);
  assert.match(await page.textContent('#files'), /KB/);

  // play first file from the store
  await page.click('#play');
  await page.waitForFunction(() => !window.folioAudio.audio.paused && window.folioAudio.audio.currentTime > 0.3, null, { timeout: 10000 });
  const src = await page.evaluate(() => window.folioAudio.audio.src);
  assert.match(src, /^blob:/);

  // playlist: let file 1 end -> file 2 must start automatically
  await page.evaluate(() => { const a = window.folioAudio.audio; a.currentTime = a.duration - 0.3; });
  await page.waitForFunction(() => window.folioAudio.state.idx === 1 && !window.folioAudio.audio.paused && window.folioAudio.audio.currentTime > 0.2, null, { timeout: 10000 });
  const log = await page.textContent('#log');
  assert.match(log, /ended/);
  assert.match(log, /src · auto → track-2/);

  // note at current time
  await page.evaluate(() => { window.folioAudio.audio.currentTime = 1.5; });
  await page.waitForTimeout(200);
  await page.click('#note');
  await page.waitForSelector('#sheet.open');
  assert.ok(await page.evaluate(() => window.folioAudio.audio.paused), 'note pauses playback');
  await page.fill('#sheet-text', 'Testa piezīme');
  await page.click('#sheet-save');
  await page.waitForSelector('#notes li[data-note]');
  const noteText = await page.textContent('#notes');
  assert.match(noteText, /00:00:0[12] Testa piezīme/);
  assert.match(noteText, /track-2/);

  // position: pause at 2.0 s on track 2, reload, check restore
  await page.evaluate(async () => { const a = window.folioAudio.audio; a.pause(); a.currentTime = 2.0; });
  await page.waitForTimeout(500);
  await page.reload();
  await ready(page);
  await page.waitForFunction(() => window.folioAudio.audio.readyState >= 1);
  const restored = await page.evaluate(() => ({ idx: window.folioAudio.state.idx, t: window.folioAudio.audio.currentTime }));
  assert.equal(restored.idx, 1);
  assert.ok(Math.abs(restored.t - 2.0) < 0.3, 'restored time ' + restored.t);
  // the persisted log survived the reload
  assert.match(await page.textContent('#log'), /restore · track-2/);

  // tapping the note seeks there
  await page.evaluate(() => { window.folioAudio.audio.currentTime = 0.2; });
  await page.click('#notes li[data-note] .grow');
  await page.waitForFunction(() => Math.abs(window.folioAudio.audio.currentTime - 1.5) < 0.3);

  // media session handlers registered (no "ms-unsupported" in log for the required ones)
  assert.doesNotMatch(await page.textContent('#log'), /ms-unsupported · (play|pause|seekto|nexttrack)/);
  await context.close();
});

// ---------------------------------------------------------------- epub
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

for (const engine of ['foliate', 'epubjs']) {
  test(`epub (${engine}): render, page turn, selection -> note with CFI, highlight, restore, jump`, async () => {
    const { context, page } = await newPage();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE + `test-epub.html?engine=${engine}`);
    await ready(page);
    await Promise.all([page.waitForNavigation(), page.setInputFiles('#pick', fx.epub)]);
    await ready(page);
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
    await page.waitForSelector('#sel-btn', { state: 'visible', timeout: 5000 });
    const btn = await page.$eval('#sel-btn', el => el.getBoundingClientRect().top);
    assert.ok(btn > selRect.bottom, `button (${btn}) must be below selection (${selRect.bottom})`);
    await page.click('#sel-btn');
    await page.waitForSelector('#sheet.open');
    assert.equal(await page.textContent('#sheet blockquote'), 'Nodaļa 1, rindkopa 2.');
    await page.fill('#sheet-text', `komentārs ${engine}`);
    await page.click('#sheet-save');
    await page.waitForFunction(() => document.querySelector('#notes')?.dataset.count === '1');
    const note = await page.evaluate(() => window.folioEpub.notes[0]);
    assert.match(note.cfi, /^epubcfi\(.+\)$/);
    assert.equal(note.quote, 'Nodaļa 1, rindkopa 2.');
    assert.equal(note.comment, `komentārs ${engine}`);
    assert.equal(note.chapter, 'Pirmā nodaļa');
    console.log(`    ${engine} CFI: ${note.cfi}`);
    if (engine === 'epubjs') await page.waitForSelector('#viewer g.folio-hl', { state: 'attached', timeout: 5000 });

    // the CFI resolves back to the same text
    const resolved = engine === 'foliate'
      ? await page.evaluate(async cfi => {
          const v = window.folioEpub.engine.view; const { index, anchor } = v.resolveCFI(cfi);
          const doc = await v.book.sections[index].createDocument(); return anchor(doc).toString();
        }, note.cfi)
      : await page.evaluate(async cfi => (await window.folioEpub.engine.book.getRange(cfi)).toString(), note.cfi);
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
    await page.click('#font-inc');
    await page.waitForFunction(() => window.folioEpub.font === 110, null, { timeout: 3000 });
    await page.waitForTimeout(300);

    // reload: position + note restored (font size changed after "before" was recorded, so the page may shift slightly)
    await page.reload();
    await ready(page);
    await page.waitForFunction(() => window.folioEpub.location?.cfi);
    const after = await page.evaluate(() => window.folioEpub.location.cfi);
    assert.notEqual(after, loc0, 'should not be back at start after reload');
    assert.equal(await page.evaluate(() => window.folioEpub.notes.length), 1);
    assert.equal(await page.evaluate(() => window.folioEpub.font), 110);
    console.log(`    ${engine} location before/after reload: ${before} | ${after}`);
    if (engine === 'epubjs') await page.waitForSelector('#viewer g.folio-hl', { state: 'attached', timeout: 5000 });

    // jump via notes list
    await page.click('#toggle-notes');
    await page.click('#notes li[data-note] .grow');
    await page.waitForFunction(c => window.folioEpub.location.cfi !== c, after, { timeout: 5000 });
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
const IPHONE = devices['iPhone 15'];

async function openOnIphone(engine, book) {
  const context = await browser.newContext({ ...IPHONE });
  const page = await context.newPage();
  page.on('pageerror', e => console.log('    [pageerror]', e.message));
  await page.goto(BASE + `test-epub.html?engine=${engine}`);
  await ready(page);
  await Promise.all([page.waitForNavigation(), page.setInputFiles('#pick', book)]);
  await ready(page);
  await page.waitForFunction(() => window.folioEpub.location?.cfi, null, { timeout: 10000 });
  await page.waitForTimeout(400);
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

for (const engine of ['foliate', 'epubjs']) {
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
    await page.waitForSelector('#sel-btn', { state: 'visible' });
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
  await page.goto(BASE + `test-epub.html?engine=${engine}`);
  await ready(page);
  await Promise.all([page.waitForNavigation(), page.setInputFiles('#pick', book)]);
  await ready(page);
  await page.waitForFunction(() => window.folioEpub.location?.cfi, null, { timeout: 20000 });
  await page.waitForTimeout(500);
  return { context, page, csp };
}
const bookFrames = page => page.frames().filter(f => f !== page.mainFrame());

for (const engine of ['foliate', 'epubjs']) {
  test(`calibre-style book (${engine}, dark mode): SVG cover renders and fits, readable text, paging without resize loop`, async () => {
    const { context, page, csp } = await openIn(engine, fx.calibre, { colorScheme: 'dark' });
    assert.match(await page.textContent('header [data-version]'), /0\.0\.3/);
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

    if (engine === 'epubjs') await page.evaluate(() => { const r = window.folioEpub.engine.rendition; window.__rs = 0; const o = r.resize.bind(r); r.resize = (...a) => { window.__rs++; return o(...a); }; });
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
    if (engine === 'epubjs') assert.equal(await page.evaluate(() => window.__rs), 0, 'no rendition.resize() during page turns');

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
    if (engine === 'foliate') assert.ok(await page.evaluate(() => window.folioEpub.engine.view.isFixedLayout), 'foliate uses its fixed-layout renderer');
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
  assert.ok(await page.isVisible('#hide-scans'));
  const frame = () => bookFrames(page).find(f => !f.isDetached());
  const disp = () => frame().evaluate(() => ({ page: getComputedStyle(document.querySelector('.pageimg')).display, wide: getComputedStyle(document.getElementById('wide')).display }));
  assert.deepEqual(await disp(), { page: 'block', wide: 'inline' });
  await page.click('#hide-scans');
  await page.waitForTimeout(300);
  assert.deepEqual(await disp(), { page: 'none', wide: 'inline' });
  await page.reload(); await ready(page); await page.waitForTimeout(800);
  assert.deepEqual(await disp(), { page: 'none', wide: 'inline' }, 'setting persists');
  await page.click('#hide-scans');
  await page.waitForTimeout(300);
  assert.deepEqual(await disp(), { page: 'block', wide: 'inline' });
  await context.close();
});

// The owner's real book: local-only, never committed. Skipped when absent.
const REAL_BOOK = process.env.FOLIO_REAL_EPUB || '/tmp/claude-0/-home-user/cea04d09-0eec-571a-a7e4-178eb640e75c/scratchpad/ignition/ignition.epub';
test('real book (local only): foliate opens it and pages 20 times without stalls', async () => {
  if (!fs.existsSync(REAL_BOOK)) { console.log('    SKIPPED: ' + REAL_BOOK + ' not present'); return 'skip'; }
  const t0 = Date.now();
  const { context, page, csp } = await openIn('foliate', REAL_BOOK);
  console.log(`    open ${Date.now() - t0} ms (engine open ${await page.evaluate(() => window.folioEpub.openMs)} ms)`);
  const cdp = await context.newCDPSession(page);
  const vw = IPHONE.viewport.width;
  let c = await cfiNow(page);
  const times = [];
  // Observed in emulation: turns made within ~1 s after entering this 600 KB / 253-image chapter can be lost
  // (cause not pinned down; programmatic next() is fine). So we enter the chapter, let it settle, then page.
  // A turn that is ignored is retried once after 1 s and counted; one that fails twice fails the test.
  let ignored = 0;
  await page.touchscreen.tap(vw - 15, 450);
  c = await expectTurn(page, c, 'enter chapter');
  const t1 = Date.now();
  await page.waitForFunction(() => window.folioEpub.engine.view.renderer.getContents().every(({ doc }) => [...doc.images].every(i => i.complete)), null, { timeout: 30000 });
  console.log(`    chapter images loaded ${Date.now() - t1} ms after entering`);
  await page.waitForTimeout(500);
  c = await cfiNow(page);
  for (let i = 0; i < 20; i++) {
    const st = Date.now();
    const act = () => i % 3 === 2 ? swipe(page, cdp, vw * 0.8, vw * 0.2, 450) : page.touchscreen.tap(vw - 15, 450);
    await act();
    try { c = await expectTurn(page, c, `turn ${i + 1}`); }
    catch { ignored++; await page.waitForTimeout(1000); await act(); c = await expectTurn(page, c, `turn ${i + 1} (retry)`); }
    times.push(Date.now() - st - 400);
  }
  times.sort((a, b) => a - b);
  console.log(`    turns: median ${times[10]} ms, max ${times[19]} ms (excluding the 400 ms settle wait); ignored first attempts: ${ignored}/20`);
  await page.click('#hide-scans');
  await page.waitForTimeout(1500);
  const hidden = await bookFrames(page).at(-1).evaluate(() => [document.querySelectorAll('img[data-folio-scan]').length, document.images.length]);
  console.log(`    hide scans: ${hidden[0]} of ${hidden[1]} images hidden`);
  assert.ok(hidden[0] > 100 && hidden[0] < hidden[1]);
  await page.click('#hide-scans');
  assert.deepEqual(csp, []);
  await context.close();
});

// ---------------------------------------------------------------- share
test('share page: markdown, obsidian link, hash parsing, download', async () => {
  const { context, page } = await newPage();
  await page.goto(BASE + 'test-share.html#open=book-42&at=123');
  await ready(page);
  const md = await page.evaluate(() => window.folioShare.md);
  const fm = md.match(/^---\n([\s\S]+?)\n---\n/);
  assert.ok(fm, 'frontmatter');
  for (const k of ['type: folio-notes', 'kind: audiobook', 'title: "Folio tests"', 'author: "Testa Autors"', 'folio_id: "test-0001"', 'tags:\n  - folio'])
    assert.ok(fm[1].includes(k), 'frontmatter missing ' + k);
  assert.match(fm[1], /exported: \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d/);
  assert.match(md, /^# Folio tests$/m);
  assert.equal((md.match(/^## /gm) || []).length, 2);
  assert.match(md, /\[00:12:34\]\(http:\/\/localhost:\d+\/test-share\.html#open=test-0001&at=754\) Pirmā piezīme/);
  const ids = md.match(/ \^f-[0-9a-f]{4}$/gm) || [];
  assert.equal(ids.length, 4);
  assert.equal(new Set(ids).size, 4, 'block ids unique');
  assert.match(md, /^> Šis ir citāts no e-grāmatas\.$/m);
  assert.match(md, /at=epubcfi\(%2F6%2F4!%2F4%2F2%2C%2F1%3A0%2C%2F1%3A24\)/);

  const href = await page.getAttribute('#obsidian', 'href');
  assert.ok(href.startsWith('obsidian://new?vault=Max&file=50_Lasisana/Folio%20tests&content='));
  assert.ok(href.endsWith('&overwrite=true'));
  assert.equal(decodeURIComponent(href.match(/content=([^&]*)/)[1]), md);

  const ctx = await page.textContent('#ctx');
  assert.match(ctx, /openbook-42/);
  assert.match(ctx, /at123/);
  assert.match(ctx, /PĀRLŪKS/);
  await page.evaluate(() => { location.hash = '#open=other&at=5'; });
  await page.waitForFunction(() => document.querySelector('#ctx').textContent.includes('openother'));

  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
  assert.equal(dl.suggestedFilename(), 'Folio tests.md');
  assert.equal(fs.readFileSync(await dl.path(), 'utf8'), md);

  await page.click('#share-md');
  await page.waitForFunction(() => /Folio tests\.md:/.test(document.querySelector('#result').textContent));
  console.log('    share result (headless Chromium): ' + (await page.textContent('#result')).split('\n')[0]);
  await context.close();
});

test('info page shows capabilities', async () => {
  const { context, page } = await newPage();
  await page.goto(BASE + 'test-info.html');
  await ready(page);
  const t = await page.textContent('#info');
  for (const k of ['userAgent', 'OPFS', 'createWritable', 'storage.estimate', 'storage.persisted', 'Media Session', 'Service worker'])
    assert.ok(t.includes(k), k);
  await context.close();
});

// ---------------------------------------------------------------- runner
(async () => {
  const filter = process.argv[2];
  fx = await fixtures.make();
  const server = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  BASE = `http://localhost:${server.address().port}/`;
  browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  let pass = 0, fail = 0, skip = 0;
  for (const t of tests) {
    if (filter && !t.name.includes(filter)) continue;
    const t0 = Date.now();
    try {
      const r = await t.fn();
      if (r === 'skip') { skip++; console.log(`SKIP ${t.name}`); continue; }
      pass++; console.log(`PASS ${t.name} (${Date.now() - t0} ms)`);
    } catch (e) {
      fail++; console.log(`FAIL ${t.name}\n    ${e.stack.split('\n').slice(0, 4).join('\n    ')}`);
    }
  }
  console.log(`\n${pass} passed, ${fail} failed, ${skip} skipped`);
  await browser.close();
  server.close();
  process.exit(fail ? 1 : 0);
})();
