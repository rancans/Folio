// EPUB and PDF reader (#/book/<id>[?at=<cfi>] | [?page=<n>]) – makets/Reader.dc.html. foliate-js only;
// PDFs via pdf-book.js (pdf.js): same shell, Aa = zoom (Visa lapa / Pēc platuma), the app theme around the page.
// Pull-down drawer bar (grabber at the top), "Aa" sheet (size, theme, line spacing, margins, page scans),
// Saturs sheet (chapters + go to page), bottom status, selection pill (Izcelt | Piezīme) below the selection,
// tap on a highlight opens its note; "Piezīme lapai" pencil; unfinished notes are kept as drafts (js/drafts.js).
// epub-foliate.js exports open(container, file, opts) -> engine with:
//   next(), prev(), goTo(cfi|href), goToFraction(f), toc, pageList, setFontSize(pct), setLineHeight(x),
//   setTheme(name), setMargin(gap), addHighlight(cfi), removeHighlight(cfi), clearSelection(), setHideScans(on)
import * as store from '../store.js';
import { sources, files as filesDB, annotations, settings } from '../db.js';
import { $, esc, toast, icon, FolioError } from '../ui.js';
import { attachGestures } from '../gestures.js';
import * as foliate from '../epub-foliate.js';
import { effective as appTheme } from '../theme.js';
import { noteSheet } from '../note-sheet.js';
import * as drafts from '../drafts.js';

const listIcon = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg>';
const pencil = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z"/></svg>';
const THEME_NAMES = { light: 'Gaiša', sepia: 'Sēpija', dark: 'Tumša' };
const FONT_MIN = 60, FONT_MAX = 250, FONT_STEP = 10;

const TEMPLATE = `
<div id="chrome" class="chrome">
  <header class="reader-bar">
    <a class="icon-btn back" href="#/library" aria-label="Atpakaļ uz bibliotēku">${icon.back}</a>
    <h1 id="title"></h1>
    <div class="rb-actions">
      <button type="button" class="icon-btn" id="page-note-btn" aria-label="Piezīme lapai" hidden>${pencil}</button>
      <button type="button" class="icon-btn" id="toc-btn" aria-label="Saturs">${listIcon}</button>
      <button type="button" class="icon-btn aa-btn" id="aa-btn" aria-label="Burtu izmērs un tēma">Aa</button>
      <a class="icon-btn notes-btn" id="notes-link" aria-label="Piezīmes">${icon.bookmark}<span id="ncount">0</span></a>
    </div>
  </header>
  <!-- pull-down drawer handle: hangs below the bar; when the bar is hidden it is the ~44px touch zone at the top -->
  <button id="grabber" class="grabber" type="button" aria-label="Izvēlne" aria-expanded="true" aria-controls="chrome"><span class="pill"></span></button>
</div>
<div id="viewer"></div>
<footer class="reader-status">
  <div class="rs-track"><div id="rs-fill"></div></div>
  <div class="rs-row"><span id="status">Atver…</span><span id="status-pct"></span></div>
</footer>
<div id="sel-pill" class="sel-pill" role="toolbar" aria-label="Iezīmētais teksts">
  <button type="button" id="sel-hl"><span class="hl-dot"></span>Izcelt</button>
  <button type="button" id="sel-note">${pencil}Piezīme</button>
</div>
<div id="r-backdrop" class="sheet-backdrop"></div>
<div id="toc-sheet" class="sheet toc-sheet" role="dialog" aria-label="Saturs">
  <div class="grab"></div>
  <div class="sheet-head"><span></span><h3>Saturs</h3><button type="button" class="link-btn" id="toc-close">Aizvērt</button></div>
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
</div>
<div id="aa-sheet" class="sheet aa-sheet" role="dialog" aria-label="Burtu izmērs un tēma">
  <div class="grab"></div>
  <div class="sheet-head"><span></span><h3 id="aa-title">Teksts</h3><button type="button" class="link-btn strong" id="aa-close">Gatavs</button></div>
  <div id="aa-zoom" hidden>
    <div class="aa-label" id="zoom-label">Mērogs</div>
    <div class="segmented seg2" id="zoom-row" role="group" aria-labelledby="zoom-label">${[['fit-page', 'Visa lapa'], ['fit-width', 'Pēc platuma']].map(([k, t]) => `<button type="button" data-zoom="${k}">${t}</button>`).join('')}</div>
    <p class="sheet-foot">PDF lapas krāsas paliek kā failā; ap lapu – lietotnes tēma (Iestatījumi → Izskats).</p>
  </div>
  <div id="aa-text">
  <div class="aa-size">
    <button type="button" class="round-ghost aa-small" id="font-dec" aria-label="Mazāks burts">A</button>
    <input type="range" id="font-range" min="${FONT_MIN}" max="${FONT_MAX}" step="${FONT_STEP}" aria-label="Burtu izmērs">
    <button type="button" class="round-ghost aa-big" id="font-inc" aria-label="Lielāks burts">A</button>
  </div>
  <div class="aa-val" id="font-val"></div>
  <div class="aa-label">Tēma</div>
  <div class="theme-row" id="theme-row">${Object.entries(THEME_NAMES).map(([k, v]) => `<button type="button" class="theme-sw theme-${k}" data-theme="${k}"><span>Aa</span>${v}</button>`).join('')}</div>
  <div class="aa-label">Rindstarpa</div>
  <div class="segmented seg3" id="lh-row">${['Šaura', 'Vidēja', 'Plaša'].map((t, i) => `<button type="button" data-lh="${i}">${t}</button>`).join('')}</div>
  <div class="aa-label">Malas</div>
  <div class="segmented seg3" id="margin-row">${['Šauras', 'Vidējas', 'Platas'].map((t, i) => `<button type="button" data-margin="${i}">${t}</button>`).join('')}</div>
  <label class="switch-row"><span>Slēpt lapu skenējumus</span><input type="checkbox" role="switch" id="hide-scans"></label>
  <p class="sheet-foot">Izmērs, rindstarpa un malas tiek atcerētas katrai grāmatai; tēma – visām.</p>
  </div>
</div>`;

export async function mount(el, route) {
  el.classList.add('reader');
  el.innerHTML = TEMPLATE;
  const cleanups = [];
  const state = { bookId: route.id, engine: null, sel: null, notes: [], prefs: null, theme: 'light' };
  window.folioEpub = state; // for tests / debugging
  const status = msg => { $('#status').textContent = msg; };

  // ---------- selection pill: [● Izcelt | ✎ Piezīme], BELOW the selection (the iOS callout sits above) ----------
  const pill = $('#sel-pill');
  const pillShown = () => pill.classList.contains('show');
  let hideTimer;
  function onSelection(sel) {
    clearTimeout(hideTimer);
    if (!sel || !sel.quote.trim()) {
      // small delay: on touch devices the selection may collapse just before our button's click
      hideTimer = setTimeout(() => { pill.classList.remove('show'); state.sel = null; }, 400);
      return;
    }
    state.sel = sel;
    const r = sel.rect;
    pill.classList.add('show');
    const bw = pill.offsetWidth || 200, bh = pill.offsetHeight || 44;
    let top = r.bottom + 14;
    const maxTop = innerHeight - bh - 8 - (document.querySelector('.reader-status')?.offsetHeight ?? 0);
    if (top > maxTop) top = maxTop;
    let left = r.left + r.width / 2 - bw / 2;
    left = Math.max(8, Math.min(left, innerWidth - bw - 8));
    pill.style.top = `${top}px`;
    pill.style.left = `${left}px`;
  }
  pill.addEventListener('pointerdown', () => clearTimeout(hideTimer));
  const takeSelection = () => { const sel = state.sel; pill.classList.remove('show'); state.sel = null; state.engine?.clearSelection(); return sel; };
  const notePage = () => state.location?.pageEnd || state.location?.page || null;
  state.keyNote = () => keyNote();
  async function addNote(sel, data) {
    const note = await annotations.add({ sourceId: state.bookId, pos: sel.cfi, quote: sel.quote, chapter: sel.chapter || state.location?.chapter || '', page: notePage(), fraction: state.location?.fraction ?? null, ...data });
    state.notes.push(note);
    try { await state.engine?.addHighlight(sel.cfi); } catch (e) { console.warn(e); }
    renderCount();
    return note;
  }
  $('#sel-hl').onclick = async () => {
    const sel = takeSelection(); if (!sel) return;
    await addNote(sel, { type: 'highlight', comment: '', tags: [] });
    toast('Izcelts');
  };
  // drafts (0.7.0): what is typed in a note sheet survives a reload; key = book|place for a new note, note id for an edit
  const draftBase = (what, extra) => ({ sourceId: state.bookId, sourceKind: state.isPdf ? 'pdf' : 'ebook', sourceTitle: state.title,
    what, origin: 'reader', quote: '', chapter: state.location?.chapter || '', page: notePage(), fraction: state.location?.fraction ?? null, ...extra });
  const newKey = pos => `${state.bookId}|${foliate.posKey(pos)}`;
  /** a new note on a selection: sel = {cfi, quote, chapter} (a live selection, or the one stored in a draft) */
  async function selectionNote(sel, d = null) {
    const draft = d ?? draftBase('selection', { key: newKey(sel.cfi), kind: 'new', pos: sel.cfi, quote: sel.quote, chapter: sel.chapter || state.location?.chapter || '' });
    const r = await noteSheet({ title: 'Jauna piezīme', quote: sel.quote, comment: d?.comment ?? '', tags: d?.tags ?? [], baseline: { comment: '', tags: [] }, draft });
    if (!r) return;
    await addNote(sel, { type: r.comment || r.tags.length ? 'note' : 'highlight', comment: r.comment, tags: r.tags, ...(d ? { page: d.page, fraction: d.fraction, chapter: d.chapter } : {}) });
    toast('Piezīme saglabāta');
  }
  $('#sel-note').onclick = async () => {
    const sel = takeSelection(); if (!sel) return;
    await selectionNote(sel);
  };
  // tap on a highlight → its note (edit / delete); d = a draft of this edit
  async function onAnnotation(cfi, d = null) {
    const note = d ? state.notes.find(n => n.id === d.noteId) : [...state.notes].reverse().find(n => foliate.posKey(n.pos) === foliate.posKey(cfi));
    if (!note) return;
    const draft = d ?? draftBase('edit', { key: note.id, kind: 'edit', noteId: note.id, pos: note.pos, quote: note.quote, chapter: note.chapter, page: note.page, fraction: note.fraction });
    const r = await noteSheet({ title: 'Piezīme', quote: note.quote, comment: d?.comment ?? note.comment, tags: d?.tags ?? note.tags ?? [],
      baseline: { comment: note.comment, tags: note.tags ?? [] }, canDelete: true, draft });
    if (!r) return;
    if (r.delete) {
      await annotations.remove(note.id);
      state.notes = state.notes.filter(n => n !== note);
      if (!state.notes.some(n => foliate.posKey(n.pos) === foliate.posKey(note.pos))) { try { await state.engine?.removeHighlight(note.pos); } catch (e) { console.warn(e); } }
      toast('Piezīme izdzēsta', { action: { label: 'Atsaukt', run: () => undoDelete(note) } });
    } else {
      Object.assign(note, await annotations.update(note.id, { comment: r.comment, tags: r.tags, type: r.comment || r.tags.length ? 'note' : 'highlight' }));
      toast('Piezīme saglabāta');
    }
    renderCount();
  }
  async function undoDelete(note) {
    const back = await annotations.restore(note.id);
    if (!back || state.notes.some(n => n.id === note.id)) return;
    state.notes.push(back);
    try { await state.engine?.addHighlight(back.pos); } catch (e) { console.warn(e); }
    renderCount();
    toast('Piezīme atjaunota');
  }
  state.onAnnotation = onAnnotation; // tests
  function renderCount() { $('#ncount').textContent = state.notes.length; }

  // ---------- navigation ----------
  function onTap(x) {
    onUserAct();
    if (pillShown()) return; // a tap that dismisses a selection is not a page turn
    const w = innerWidth;
    if (x < w * 0.3) state.engine?.prev();
    else if (x > w * 0.7) state.engine?.next();
  }
  // keyboard (iPad/Mac/PC): ←/→, ↑/↓, PageUp/PageDown, space (shift+space back) turn pages; N = note
  // (on the selection, else on this page); Esc closes the open sheet
  const PREV = new Set(['ArrowLeft', 'ArrowUp', 'PageUp']), NEXT = new Set(['ArrowRight', 'ArrowDown', 'PageDown']);
  function onKey(e) {
    onUserAct();
    if (e.key === 'Escape' && openedSheet) { closeSheet(); return; }
    if (openedSheet || document.querySelector('#book-note-sheet.open, #action-sheet.open, #confirm-sheet.open')) return;
    if (e.target?.closest?.('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target?.closest?.('button, a') && (e.key === ' ' || e.key === 'Enter')) return; // space/enter on a focused control activates it
    if (PREV.has(e.key) || (e.key === ' ' && e.shiftKey)) { e.preventDefault(); state.engine?.prev(); }
    else if (NEXT.has(e.key) || e.key === ' ') { e.preventDefault(); state.engine?.next(); }
    else if (e.key === 'n' || e.key === 'N') { e.preventDefault(); keyNote(); }
  }
  async function keyNote(d = null) {
    if (!d && state.sel) { $('#sel-note').click(); return; }
    // EPUB: the CFI of the screen; PDF: the page (no rectangles = nothing to highlight)
    const pos = d?.pos ?? (state.engine?.isPdf ? (state.location?.page ? { page: +state.location.page } : null) : state.location?.cfi);
    if (!pos) return;
    const page = d ? d.page : notePage(), chapter = d ? d.chapter : state.location?.chapter || '';
    const where = [chapter, page ? `lpp. ${page}` : null].filter(Boolean).join(' · ');
    const draft = d ?? draftBase('page', { key: newKey(pos), kind: 'new', pos });
    const r = await noteSheet({ title: 'Piezīme lapai', where, comment: d?.comment ?? '', tags: d?.tags ?? [], baseline: { comment: '', tags: [] }, draft });
    if (!r || (!r.comment && !r.tags.length)) return;
    const note = await annotations.add({ sourceId: state.bookId, type: 'note', pos, quote: '', chapter, page, fraction: d ? d.fraction : state.location?.fraction ?? null, comment: r.comment, tags: r.tags });
    state.notes.push(note);
    renderCount();
    toast('Piezīme saglabāta');
  }
  /** reopen an unfinished note (library card, or the toast below) */
  async function resumeDraft(d) {
    if (d.what === 'edit') {
      if (!state.notes.some(n => n.id === d.noteId)) { await drafts.remove(d.key); toast('Šī piezīme vairs nav – melnraksts atmests'); return; }
      return onAnnotation(null, d);
    }
    if (d.what === 'selection') return selectionNote({ cfi: d.pos, quote: d.quote, chapter: d.chapter }, d);
    return keyNote(d);
  }
  state.resumeDraft = resumeDraft;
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
    // past 40% of the travel, and at least 44 px when opening (the 0.3.0 bar is short, so 40% alone is a twitch)
    else open = d.open ? shown > 0.6 : shown * T >= Math.max(0.4 * T, 44);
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
  attachGestures($('#viewer'), { onTap, getSelection: () => document.getSelection(),
    onSwipe: dir => { if (!state.engine?.isPdf) return; onUserAct(); dir === 'next' ? state.engine.next() : state.engine.prev(); } });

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
  // bottom status: "N. nodaļa · X lpp. līdz beigām" (of the chapter) on the left, % of the book on the right
  function renderStatus() {
    const l = state.location; if (!l) return;
    const parts = [];
    if (l.pagesKind === 'pdf') {
      if (l.chapter) parts.push(l.chapter);
      parts.push(`lpp. ${l.page} no ${state.engine?.pageCount ?? state.lastPage}`);
    } else if (l.chapterNo) parts.push(`${l.chapterNo}. nodaļa`); else if (l.chapter) parts.push(l.chapter);
    if (l.pagesKind !== 'pdf' && l.pagesLeft != null) parts.push(l.pagesLeft === 0 ? 'nodaļas beigas' : `${l.pagesLeft} lpp. līdz beigām`);
    status(parts.join(' · '));
    const pct = l.fraction != null ? Math.round(l.fraction * 100) : null;
    $('#status-pct').textContent = pct != null ? `${pct}%` : '';
    $('#rs-fill').style.width = `${pct ?? 0}%`;
    const st = $('#status');
    st.dataset.page = l.page ?? ''; st.title = [l.page && state.lastPage ? `lpp. ${pageText(l)} no ${state.lastPage}` : '', l.chapter].filter(Boolean).join(' · ');
  }
  function onRelocate({ cfi, chapter, tocHref, page, pageEnd, fraction, chapterNo, pagesLeft, pagesKind }) {
    if (pagesKind === 'pdf') cfi = `page:${page}`; // a PDF position is its page
    // first page turn = a relocation shortly after a user action (foliate also relocates on its own while laying out)
    if (state.opened && !autoHidden && Date.now() - lastAct < 2000 && cfi !== state.location?.cfi) { autoHidden = true; setChrome(false); }
    state.location = { cfi, chapter, tocHref, page, pageEnd, fraction, chapterNo, pagesLeft, pagesKind };
    renderStatus();
    clearTimeout(relocTimer);
    const pos = pagesKind === 'pdf' ? { page: +page } : cfi;
    saveSoon = () => sources.setProgress(state.bookId, { pos, fraction, label: chapter || '' });
    relocTimer = setTimeout(() => { saveSoon(); saveSoon = null; }, 300);
  }

  // ---------- sheets (Saturs, Aa) share one backdrop ----------
  const back = $('#r-backdrop');
  let openedSheet = null;
  function showSheet(sheet) {
    closeSheet();
    openedSheet = sheet;
    back.classList.add('open'); sheet.classList.add('open');
  }
  function closeSheet() {
    if (!openedSheet) return;
    openedSheet.classList.remove('open'); back.classList.remove('open');
    openedSheet = null;
    document.activeElement?.blur?.();
  }
  back.onclick = closeSheet;

  // ---------- "Aa": size, theme, line spacing, margins, page scans ----------
  // size/spacing/margins/scans are remembered per book (source.reader); the theme for all books
  const savePrefs = async () => {
    const p = { ...state.prefs };
    await sources.update(state.bookId, s => { s.reader = p; });
    await settings.set('readerFont', p.font);            // default for books opened for the first time
    await settings.set('readerHideScans', p.hideScans);
  };
  function renderAa() {
    const p = state.prefs;
    $('#font-range').value = p.font;
    $('#font-val').textContent = `${p.font}%`;
    $('#font-dec').disabled = p.font <= FONT_MIN; $('#font-inc').disabled = p.font >= FONT_MAX;
    for (const b of el.querySelectorAll('[data-theme]')) b.setAttribute('aria-pressed', String(b.dataset.theme === state.theme));
    for (const b of el.querySelectorAll('[data-lh]')) b.setAttribute('aria-pressed', String(+b.dataset.lh === p.lh));
    for (const b of el.querySelectorAll('[data-margin]')) b.setAttribute('aria-pressed', String(+b.dataset.margin === p.margin));
    $('#hide-scans').checked = !!p.hideScans;
    for (const b of el.querySelectorAll('[data-zoom]')) b.setAttribute('aria-pressed', String(b.dataset.zoom === (p.zoom || 'fit-page')));
  }
  $('#zoom-row').onclick = async e => {
    const b = e.target.closest('[data-zoom]'); if (!b) return;
    state.prefs.zoom = b.dataset.zoom;
    state.engine?.setZoom(state.prefs.zoom);
    renderAa();
    await sources.update(state.bookId, s => { s.reader = { ...state.prefs }; });
  };
  function applyThemeChrome() {
    if (state.isPdf) state.theme = appTheme(); // PDF: the app's light/dark around the page
    const t = foliate.THEMES[state.theme] ?? foliate.THEMES.light;
    el.dataset.theme = state.theme;
    $('#viewer').style.background = t.bg;          // = the book page: nothing light shows through while turning
    $('#viewer').style.colorScheme = t.scheme;
  }
  async function setFont(pct) {
    state.prefs.font = Math.max(FONT_MIN, Math.min(FONT_MAX, Math.round(pct / FONT_STEP) * FONT_STEP));
    state.engine?.setFontSize(state.prefs.font);
    renderAa(); await savePrefs();
  }
  $('#font-dec').onclick = () => setFont(state.prefs.font - FONT_STEP);
  $('#font-inc').onclick = () => setFont(state.prefs.font + FONT_STEP);
  $('#font-range').onchange = e => setFont(+e.target.value);
  $('#font-range').oninput = e => { $('#font-val').textContent = `${e.target.value}%`; };
  $('#theme-row').onclick = async e => {
    const b = e.target.closest('[data-theme]'); if (!b) return;
    state.theme = b.dataset.theme;
    applyThemeChrome();
    state.engine?.setTheme(state.theme);
    renderAa();
    await settings.set('readerTheme', state.theme);
  };
  $('#lh-row').onclick = async e => {
    const b = e.target.closest('[data-lh]'); if (!b) return;
    state.prefs.lh = +b.dataset.lh;
    state.engine?.setLineHeight(foliate.LINE_HEIGHTS[state.prefs.lh]);
    renderAa(); await savePrefs();
  };
  $('#margin-row').onclick = async e => {
    const b = e.target.closest('[data-margin]'); if (!b) return;
    state.prefs.margin = +b.dataset.margin;
    state.engine?.setMargin(foliate.MARGINS[state.prefs.margin]);
    renderAa(); await savePrefs();
  };
  // "Slēpt lapu skenējumus": hide full-page scan images in IA abbyy2epub books
  $('#hide-scans').onchange = async e => {
    state.prefs.hideScans = e.target.checked;
    state.hideScans = state.prefs.hideScans;
    state.engine?.setHideScans?.(state.hideScans);
    await savePrefs();
  };
  $('#aa-btn').onclick = () => { renderAa(); showSheet($('#aa-sheet')); };
  $('#aa-close').onclick = closeSheet;

  // ---------- "Saturs": table of contents + go to page / place ----------
  const tocSheet = $('#toc-sheet');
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
    const hasPages = e.pageList.length > 0 || e.isPdf;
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
    showSheet(tocSheet);
    tocSheet.querySelector('li.current')?.scrollIntoView({ block: 'center' });
  }
  const closeToc = closeSheet;
  async function goToPage(n) {
    const e = state.engine, list = e.pageList, want = String(n).trim();
    if (e.isPdf) {
      const k = Math.round(+want);
      if (!(k >= 1 && k <= e.pageCount)) { toast(`Lapa ${want} nav atrasta`); return false; }
      closeToc(); onUserAct(); setChrome(false);
      await e.goTo(k - 1);
      return true;
    }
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
  $('#page-go').onclick = () => goToPage($('#page-input').value);
  $('#page-input').addEventListener('keydown', ev => { if (ev.key === 'Enter') goToPage(ev.target.value); });
  $('#fraction-input').oninput = ev => { $('#fraction-label').textContent = `${ev.target.value}%`; };
  $('#fraction-go').onclick = async () => { const f = +$('#fraction-input').value / 100; closeToc(); onUserAct(); setChrome(false); await state.engine.goToFraction(f); };
  state.goToPage = goToPage; // for tests

  // ---------- open ----------
  const dispose = () => { for (const f of cleanups.reverse()) { try { f(); } catch (e) { console.warn(e); } } if (window.folioEpub === state) window.folioEpub = null; };
  try {
    const src = await sources.get(route.id);
    if (src?.orphan) throw new FolioError('missing', 'Grāmatas fails nav šajā ierīcē', { sourceId: src.id });
    if (!src || src.removedAt || (src.kind !== 'ebook' && src.kind !== 'pdf')) throw new FolioError('nosource', 'Grāmata nav atrasta');
    const isPdf = state.isPdf = src.kind === 'pdf';
    const [file0] = await filesDB.bySource(src.id);
    if (!file0) throw new FolioError('missing', 'Grāmatas fails nav atrasts', { sourceId: src.id });
    state.prefs = isPdf ? { zoom: 'fit-page', ...(src.reader ?? {}) }
      : { font: await settings.get('readerFont'), lh: 1, margin: 1, hideScans: !!(await settings.get('readerHideScans')), ...(src.reader ?? {}) };
    if (isPdf) {
      // PDF: Aa is the zoom only
      $('#aa-text').hidden = true; $('#aa-zoom').hidden = false; $('#aa-title').textContent = 'Skats';
      $('#aa-btn').setAttribute('aria-label', 'Mērogs'); $('#aa-sheet').setAttribute('aria-label', 'Skats');
    }
    // "Piezīme lapai" (EPUB and PDF; on scans there is nothing to select)
    $('#page-note-btn').hidden = false;
    $('#page-note-btn').onclick = () => { onUserAct(); keyNote(); };
    state.title = src.title;
    state.hideScans = !!state.prefs.hideScans;
    state.theme = (await settings.get('readerTheme')) || 'light';
    applyThemeChrome();
    $('#title').textContent = src.title;
    $('#notes-link').href = `#/notes/${encodeURIComponent(src.id)}`;
    state.notes = await annotations.bySource(src.id);
    renderCount();
    sources.touch(src.id);
    let raw;
    try { raw = await store.getFile(file0.id, file0.backend); } catch (e) { throw new FolioError('missing', e.message, { sourceId: src.id }); }
    const file = new File([raw], file0.name || (isPdf ? 'book.pdf' : 'book.epub'), { type: isPdf ? 'application/pdf' : 'application/epub+zip' });
    const at = route.query?.get('at');
    const pageParam = parseInt(route.query?.get('page'), 10);
    const t0 = performance.now();
    // print page labels come in before the first relocate, so the status can say "lpp. N no M"
    try {
      let book = file;
      if (isPdf) { const { makePDF } = await import('../pdf-book.js'); book = await makePDF(file); }
      state.engine = await foliate.open($('#viewer'), book, {
        pdf: isPdf, zoom: state.prefs.zoom, lastPage: pageParam > 0 ? pageParam : src.progress?.pos?.page ?? null,
        lastCfi: isPdf ? null : at || src.progress?.pos || null, font: state.prefs.font, hideScans: state.hideScans, theme: state.theme,
        lineHeight: foliate.LINE_HEIGHTS[state.prefs.lh] ?? foliate.LINE_HEIGHTS[1], margin: foliate.MARGINS[state.prefs.margin] ?? foliate.MARGINS[1],
        onSelection, onRelocate, onTap, onKey, onUserAct, onAnnotation,
        onBusy: busy => { if (busy) status('Ielādē…'); else renderStatus(); },
        onBook: book => { state.lastPage = isPdf ? String(book.sections.length) : lastPageLabel(book.pageList ?? []); },
        highlights: () => state.notes.map(n => n.pos),
      });
    } catch (e) { console.error(e); throw new FolioError('corrupt', e.message, { sourceId: src.id }); }
    state.openMs = Math.round(performance.now() - t0);
    setTimeout(() => { state.opened = true; }, 0);
    for (const n of state.notes) { try { await state.engine.addHighlight(n.pos); } catch (e) { console.warn('highlight', e); } }
    cleanups.push(() => { try { state.engine?.view?.close?.(); } catch {} state.engine?.view?.remove(); try { state.engine?.view?.book?.destroy?.(); } catch {} });
    // an unfinished note of this book: reopen it (library card → &draft=) or offer it
    const pending = await drafts.forSource(src.id);
    const want = pending.find(d => d.key === route.query?.get('draft'));
    if (want) setTimeout(() => resumeDraft(want), 0);
    else if (pending.length) toast(`Nepabeigta piezīme · ${drafts.placeLabel(pending[0])}`, { ms: 8000, action: { label: 'Turpināt', run: () => resumeDraft(pending[0]) } });
    if (isPdf) { // the app theme can change while reading (Auto + system switch)
      const mq = matchMedia('(prefers-color-scheme: dark)'), onScheme = () => applyThemeChrome();
      mq.addEventListener('change', onScheme); cleanups.push(() => mq.removeEventListener('change', onScheme));
    }

  } catch (e) { dispose(); throw e; } // the error screen replaces the reader: no key handlers left behind
  return dispose;
}
