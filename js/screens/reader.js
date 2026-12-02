// EPUB reader (#/book/<id>[?at=<cfi>]). Phase 1: the 0.0.4 foliate reader (Saturs sheet, page jump,
// pull-down bar) adapted to the library data layer; the redesign per makets/Reader.dc.html is phase 3.
// epub-foliate.js exports open(container, file, opts) -> engine with:
//   next(), prev(), goTo(cfi|href), goToFraction(f), toc, pageList, setFontSize(pct), addHighlight(cfi),
//   removeHighlight(cfi), clearSelection(), setHideScans(on)
import * as store from '../store.js';
import { sources, files as filesDB, annotations, settings } from '../db.js';
import { $, esc, toast, openSheet, icon } from '../ui.js';
import { attachGestures } from '../gestures.js';
import * as foliate from '../epub-foliate.js';

const TEMPLATE = `
<div id="chrome" class="chrome">
  <header class="bar reader-bar"><a class="back" href="#/library" aria-label="Atpakaļ uz bibliotēku">${icon.back}<span>Bibliotēka</span></a>
    <h1 id="title"></h1>
    <a class="icon-btn accent" id="notes-link" aria-label="Piezīmes">${icon.bookmark}<span id="ncount">0</span></a></header>
  <div class="reader-tools">
    <button id="toc-btn" class="primary">Saturs</button>
    <button id="font-dec" aria-label="Mazāks burts">A−</button>
    <button id="font-inc" aria-label="Lielāks burts">A+</button>
    <button id="hide-scans" title="Slēpt lapu skenējumus">🖼 rādīti</button>
  </div>
  <div class="muted" id="status">Atver…</div>
  <!-- pull-down drawer handle: hangs below the bar; when the bar is hidden it is the ~44px touch zone at the top -->
  <button id="grabber" class="grabber" type="button" aria-label="Izvēlne" aria-expanded="true" aria-controls="chrome"><span class="pill"></span></button>
</div>
<div id="viewer"></div>
<button id="sel-btn" type="button">✎ Piezīme</button>
<div id="toc-backdrop" class="sheet-backdrop"></div>
<div id="toc-sheet" class="sheet toc-sheet" role="dialog" aria-label="Saturs">
  <div class="grab"></div>
  <div class="row"><h3 class="grow" style="margin:0">Saturs</h3><button id="toc-close">Aizvērt</button></div>
  <div id="goto-page" class="card">
    <label for="page-input"><b>Pāriet uz lapu</b></label>
    <div class="row"><input id="page-input" type="number" inputmode="numeric" min="1" style="width:6em">
      <span class="muted" id="page-of"></span><span class="grow"></span><button id="page-go" class="primary">Iet</button></div>
    <div class="muted" id="page-current"></div>
  </div>
  <div id="goto-fraction" class="card" hidden>
    <label for="fraction-input"><b>Pāriet uz vietu</b> <span class="muted" id="fraction-label"></span></label>
    <div class="row"><input id="fraction-input" type="range" min="0" max="100" step="1" class="grow">
      <button id="fraction-go" class="primary">Iet</button></div>
  </div>
  <ul class="list toc-list" id="toc-list"></ul>
</div>`;

export async function mount(el, route) {
  el.classList.add('reader');
  el.innerHTML = TEMPLATE;
  const cleanups = [];
  const state = { bookId: route.id, engine: null, sel: null, font: 100, notes: [] };
  window.folioEpub = state; // for tests / debugging
  const status = msg => { $('#status').textContent = msg; };

  // ---------- selection button ----------
  const selBtn = $('#sel-btn');
  let hideTimer;
  function onSelection(sel) {
    clearTimeout(hideTimer);
    if (!sel || !sel.quote.trim()) {
      // small delay: on touch devices the selection may collapse just before our button's click
      hideTimer = setTimeout(() => { selBtn.style.display = 'none'; state.sel = null; }, 400);
      return;
    }
    state.sel = sel;
    const r = sel.rect;
    selBtn.style.display = 'inline-flex';
    const bw = selBtn.offsetWidth || 120, bh = selBtn.offsetHeight || 44;
    // BELOW the selection: the iOS system callout sits above it and cannot be removed.
    let top = r.bottom + 12;
    if (top + bh > innerHeight - 8) top = innerHeight - bh - 8;
    let left = r.left + r.width / 2 - bw / 2;
    left = Math.max(8, Math.min(left, innerWidth - bw - 8));
    selBtn.style.top = `${top}px`;
    selBtn.style.left = `${left}px`;
  }
  // keep the selection captured even if it collapses on touch start
  selBtn.addEventListener('pointerdown', () => clearTimeout(hideTimer));
  selBtn.addEventListener('click', async () => {
    const sel = state.sel;
    selBtn.style.display = 'none';
    if (!sel) return;
    const comment = await openSheet({ title: 'Piezīme', quote: sel.quote });
    if (comment === null) return;
    const note = await annotations.add({ sourceId: state.bookId, type: comment.trim() ? 'note' : 'highlight', pos: sel.cfi, quote: sel.quote, comment, chapter: sel.chapter || '' });
    state.notes.push(note);
    state.engine?.clearSelection();
    try { await state.engine?.addHighlight(sel.cfi); } catch (e) { console.warn(e); }
    toast('Piezīme saglabāta');
    renderCount();
  });
  function renderCount() { $('#ncount').textContent = state.notes.length; }

  // ---------- navigation ----------
  function onTap(x) {
    onUserAct();
    if (selBtn.style.display === 'inline-flex') return; // a tap that dismisses a selection is not a page turn
    const w = innerWidth;
    if (x < w * 0.3) state.engine?.prev();
    else if (x > w * 0.7) state.engine?.next();
  }
  function onKey(e) {
    onUserAct();
    if ($('#sheet')?.classList.contains('open') || $('#toc-sheet').classList.contains('open')) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); state.engine?.prev(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); state.engine?.next(); }
  }
  document.addEventListener('keydown', onKey);
  cleanups.push(() => document.removeEventListener('keydown', onKey));
  // taps on the reader outside the book iframe (margins/gaps); touches inside the iframe are handled by the
  // engine adapters (events do not bubble out of an iframe).
  // ---------- reader bar: pull-down drawer with a grabber handle ----------
  // Vertical drags only work on the bar itself and on its grabber (the ~44px zone at the top of the reader);
  // vertical swipes over the book do nothing. The drawer follows the finger and snaps open/closed past 40%
  // of its travel or on a flick. Tapping the grabber (a real button) also toggles it. A centre tap on the
  // book does nothing (owner's choice). Not remembered across sessions: starts open, hides after the first page turn.
  const chrome = $('#chrome');
  const grabber = $('#grabber');
  function setChrome(visible) {
    chrome.classList.toggle('hidden', !visible);
    chrome.style.transform = '';
    document.body.dataset.chrome = visible ? 'shown' : 'hidden';
    grabber.setAttribute('aria-expanded', String(visible));
  }
  state.setChrome = setChrome;
  const isOpen = () => !chrome.classList.contains('hidden');
  // travel = how far the bar moves between open and hidden (all of it except the safe-area strip)
  const travel = () => chrome.offsetHeight - (parseFloat(getComputedStyle(chrome).paddingTop) || 0);
  let drag = null, suppressClick = false;
  function dragStart(e) {
    if (drag || (e.pointerType === 'mouse' && e.button !== 0)) return;
    drag = { id: e.pointerId, y0: e.clientY, x0: e.clientX, t0: e.timeStamp, open: isOpen(), active: false, y: e.clientY, t: e.timeStamp, vy: 0, target: e.currentTarget };
  }
  function dragMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const dy = e.clientY - drag.y0, dx = e.clientX - drag.x0;
    if (!drag.active) {
      if (Math.abs(dy) < 8 || Math.abs(dy) < 1.5 * Math.abs(dx)) return; // not (yet) a vertical drag
      drag.active = true;
      try { drag.target.setPointerCapture(e.pointerId); } catch {}
      chrome.classList.add('dragging');
    }
    const dt = e.timeStamp - drag.t;
    if (dt > 0) drag.vy = 0.7 * ((e.clientY - drag.y) / dt) + 0.3 * drag.vy;
    drag.y = e.clientY; drag.t = e.timeStamp;
    const T = travel();
    const off = Math.min(T, Math.max(0, (drag.open ? 0 : T) - dy)); // 0 = open, T = hidden
    chrome.style.transform = `translateY(${-off}px)`;
    drag.off = off;
  }
  function dragEnd(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag; drag = null;
    if (!d.active) return; // a tap: buttons/grabber get their click
    suppressClick = true; setTimeout(() => { suppressClick = false; }, 0);
    chrome.classList.remove('dragging');
    const T = travel(), shown = 1 - (d.off ?? 0) / T;
    let open;
    if (Math.abs(d.vy) > 0.5) open = d.vy > 0;            // flick (px/ms)
    else open = d.open ? shown > 0.6 : shown > 0.4;        // past 40% of the travel
    onUserAct();
    setChrome(open);
  }
  for (const el of [chrome]) { // the grabber is inside #chrome, so its events bubble here
    el.addEventListener('pointerdown', dragStart);
    el.addEventListener('pointermove', dragMove);
    el.addEventListener('pointerup', dragEnd);
    el.addEventListener('pointercancel', e => { if (drag?.id === e.pointerId) { drag = null; chrome.classList.remove('dragging'); setChrome(isOpen()); } });
  }
  chrome.addEventListener('click', e => { if (suppressClick) { e.stopPropagation(); e.preventDefault(); } }, true);
  grabber.addEventListener('click', () => { onUserAct(); setChrome(!isOpen()); });
  setChrome(true);

  // foliate's paginator handles horizontal swipes itself, also on its margins, so only taps here.
  attachGestures($('#viewer'), { onTap, getSelection: () => document.getSelection() });

  // print pages on screen: "42", or "42–43" when a page break is on this screen
  const pageText = l => l.pageEnd && l.pageEnd !== l.page ? `${l.page}–${l.pageEnd}` : l.page;
  // true when print page `label` is (partly) on the current screen
  const pageOnScreen = (l, label) => !!l?.page && (l.page === label || l.pageEnd === label ||
    (isNum(label) && isNum(l.page) && isNum(l.pageEnd) && +l.page <= +label && +label <= +l.pageEnd));
  state.pageOnScreen = label => pageOnScreen(state.location, label);
  let relocTimer, saveSoon = null;
  cleanups.push(() => { clearTimeout(relocTimer); saveSoon?.(); });
  let autoHidden = false, lastAct = 0;
  const onUserAct = () => { lastAct = Date.now(); };
  function onRelocate({ cfi, chapter, tocHref, page, pageEnd, fraction }) {
    // first page turn = a relocation shortly after a user action (foliate also relocates on its own while laying out)
    if (state.opened && !autoHidden && Date.now() - lastAct < 2000 && cfi !== state.location?.cfi) { autoHidden = true; setChrome(false); }
    state.location = { cfi, chapter, tocHref, page, pageEnd, fraction };
    const parts = [];
    if (page && state.lastPage) parts.push(`lpp. ${pageText(state.location)} no ${state.lastPage}`);
    if (fraction != null) parts.push(`${Math.round(fraction * 100)}%`);
    if (chapter) parts.push(chapter);
    status(parts.join(' · '));
    clearTimeout(relocTimer);
    saveSoon = () => sources.setProgress(state.bookId, { pos: cfi, fraction, label: chapter || '' });
    relocTimer = setTimeout(() => { saveSoon(); saveSoon = null; }, 300);
  }

  // ---------- font size ----------
  async function setFont(pct) {
    state.font = Math.max(60, Math.min(250, pct));
    await settings.set('readerFont', state.font);
    state.engine?.setFontSize(state.font);
    toast(`Burtu izmērs ${state.font}%`, 1000);
  }
  $('#font-dec').onclick = () => setFont(state.font - 10);
  $('#font-inc').onclick = () => setFont(state.font + 10);

  // "Slēpt lapu skenējumus": hide full-page scan images in IA abbyy2epub books
  const scansBtn = $('#hide-scans');
  function renderScansBtn() { scansBtn.textContent = state.hideScans ? '🖼 slēpti' : '🖼 rādīti'; scansBtn.setAttribute('aria-pressed', String(state.hideScans)); }
  scansBtn.onclick = async () => {
    state.hideScans = !state.hideScans;
    await settings.set('readerHideScans', state.hideScans);
    renderScansBtn();
    state.engine?.setHideScans?.(state.hideScans);
  };

  // ---------- "Saturs": table of contents + go to page / place ----------
  const tocSheet = $('#toc-sheet'), tocBack = $('#toc-backdrop');
  const norm = h => (h || '').replace(/^\.?\//, '');
  const isNum = l => /^\d+$/.test(String(l).trim());
  function lastPageLabel(list) {
    if (!list.length) return null;
    const nums = list.map(p => p.label?.trim()).filter(isNum).map(Number);
    return nums.length ? String(Math.max(...nums)) : list.at(-1).label?.trim();
  }
  function flatToc(items, depth = 0, out = []) {
    for (const it of items ?? []) { out.push({ ...it, depth }); flatToc(it.subitems, depth + 1, out); }
    return out;
  }
  function openToc() {
    const e = state.engine;
    if (!e) { toast('Vispirms atver grāmatu'); return; }
    const cur = state.location ?? {};
    // chapters
    const items = flatToc(e.toc);
    const curHref = norm(cur.tocHref);
    $('#toc-list').innerHTML = items.length ? items.map((it, i) => `<li data-toc="${i}" class="${norm(it.href) === curHref ? 'current' : ''}"
        style="padding-left:${14 + it.depth * 18}px"><span class="grow">${esc(it.label?.trim() || '—')}</span></li>`).join('')
      : '<li class="muted">Grāmatai nav satura rādītāja</li>';
    $('#toc-list').onclick = async ev => {
      const li = ev.target.closest('[data-toc]');
      if (!li) return;
      closeToc();
      onUserAct(); setChrome(false); // the target would be under the overlay bar
      await e.goTo(items[+li.dataset.toc].href);
    };
    // go to print page, or to a place (fraction) when the book has no page list
    const hasPages = e.pageList.length > 0;
    $('#goto-page').hidden = !hasPages;
    $('#goto-fraction').hidden = hasPages;
    if (hasPages) {
      $('#page-of').textContent = state.lastPage ? `no ${state.lastPage}` : '';
      $('#page-current').textContent = cur.page ? `Pašlaik: lpp. ${pageText(cur)}` : '';
      $('#page-input').value = cur.page && isNum(cur.page) ? cur.page : '';
    } else {
      const pct = Math.round((cur.fraction ?? 0) * 100);
      $('#fraction-input').value = pct;
      $('#fraction-label').textContent = `${pct}%`;
    }
    tocBack.classList.add('open'); tocSheet.classList.add('open');
    tocSheet.querySelector('li.current')?.scrollIntoView({ block: 'center' });
  }
  function closeToc() { tocBack.classList.remove('open'); tocSheet.classList.remove('open'); document.activeElement?.blur?.(); }
  async function goToPage(n) {
    const e = state.engine, list = e.pageList, want = String(n).trim();
    let item = list.find(p => p.label?.trim() === want);
    if (!item && isNum(want)) {
      // nearest numbered page at or after N (page lists can have gaps)
      item = list.filter(p => isNum(p.label)).sort((a, b) => a.label - b.label).find(p => +p.label >= +want);
    }
    if (!item) { toast(`Lapa ${want} nav atrasta`); return false; }
    closeToc();
    onUserAct(); setChrome(false);
    await e.goTo(item.href);
    return true;
  }
  state.engine = null;
  $('#toc-btn').onclick = openToc;
  $('#toc-close').onclick = closeToc;
  tocBack.onclick = closeToc;
  $('#page-go').onclick = () => goToPage($('#page-input').value);
  $('#page-input').addEventListener('keydown', ev => { if (ev.key === 'Enter') goToPage(ev.target.value); });
  $('#fraction-input').oninput = ev => { $('#fraction-label').textContent = `${ev.target.value}%`; };
  $('#fraction-go').onclick = async () => { const f = +$('#fraction-input').value / 100; closeToc(); onUserAct(); setChrome(false); await state.engine.goToFraction(f); };
  state.goToPage = goToPage; // for tests

  // ---------- open ----------
  const src = await sources.get(route.id);
  if (!src || src.removedAt || src.kind !== 'ebook') throw new Error('Grāmata nav atrasta');
  const [file0] = await filesDB.bySource(src.id);
  if (!file0) throw new Error('Grāmatas fails nav atrasts');
  state.font = await settings.get('readerFont');
  state.hideScans = !!(await settings.get('readerHideScans'));
  renderScansBtn();
  $('#title').textContent = src.title;
  $('#notes-link').href = `#/notes/${encodeURIComponent(src.id)}`;
  state.notes = await annotations.bySource(src.id);
  renderCount();
  sources.touch(src.id);
  const raw = await store.getFile(file0.id, file0.backend);
  const file = new File([raw], file0.name || 'book.epub', { type: 'application/epub+zip' });
  const at = route.query?.get('at');
  const t0 = performance.now();
  // print page labels come in before the first relocate, so the status can say "lpp. N no M"
  state.engine = await foliate.open($('#viewer'), file, {
    lastCfi: at || src.progress?.pos || null, font: state.font, hideScans: state.hideScans, onSelection, onRelocate, onTap, onKey, onUserAct,
    onBook: book => { state.lastPage = lastPageLabel(book.pageList ?? []); },
    highlights: () => state.notes.map(n => n.pos),
  });
  state.openMs = Math.round(performance.now() - t0);
  setTimeout(() => { state.opened = true; }, 0);
  for (const n of state.notes) { try { await state.engine.addHighlight(n.pos); } catch (e) { console.warn('highlight', e); } }
  cleanups.push(() => { try { state.engine?.view?.close?.(); } catch {} state.engine?.view?.remove(); });

  return () => { for (const f of cleanups.reverse()) { try { f(); } catch (e) { console.warn(e); } } if (window.folioEpub === state) window.folioEpub = null; };
}
