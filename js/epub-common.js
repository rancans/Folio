// EPUB test page (risk R2): engine-independent part.
// Engines (epub-foliate.js / epub-epubjs.js) export open(container, file, opts) -> engine with:
//   next(), prev(), goTo(cfi), setFontSize(pct), addHighlight(cfi), removeHighlight(cfi), clearSelection()
// and call opts.onSelection({cfi, quote, chapter, rect}|null), opts.onRelocate({cfi, chapter, fraction}),
// opts.onTap(clientX), opts.onKey(event).
import * as store from './store.js';
import { kv, notes as notesDB } from './db.js';
import { $, esc, toast, openSheet, initPage } from './ui.js';
import { attachGestures } from './gestures.js';

initPage();

const engineName = new URLSearchParams(location.search).get('engine') === 'epubjs' ? 'epubjs' : 'foliate';
document.querySelector(`.tabs a[data-engine="${engineName}"]`).classList.add('on');
document.title = `Folio – EPUB (${engineName})`;

const FONT_KEY = 'epub:font';
const SCANS_KEY = 'epub:hideScans';
const state = { bookId: null, engine: null, sel: null, font: 100, notes: [] };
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
  const note = { kind: 'epub', engine: engineName, bookId: state.bookId, cfi: sel.cfi, quote: sel.quote, comment, chapter: sel.chapter || '' };
  note.id = await notesDB.add(note);
  state.engine?.clearSelection();
  try { await state.engine?.addHighlight(sel.cfi); } catch (e) { console.warn(e); }
  toast('Piezīme saglabāta');
  renderNotes();
});

// ---------- notes list ----------
async function loadNotes() {
  state.notes = (await notesDB.where(n => n.kind === 'epub' && n.engine === engineName && n.bookId === state.bookId))
    .sort((a, b) => a.created.localeCompare(b.created));
}
async function renderNotes() {
  await loadNotes();
  $('#ncount').textContent = state.notes.length;
  const ul = $('#notes');
  ul.dataset.count = state.notes.length;
  ul.innerHTML = state.notes.length ? state.notes.map(n => `<li data-note="${n.id}"><span class="grow">
      <b>${esc(n.chapter || '—')}</b> · „${esc(n.quote.slice(0, 140))}”<br>${esc(n.comment)}
      <br><code class="muted">${esc(n.cfi)}</code></span>
      <button class="danger" data-ndel="${n.id}" aria-label="Dzēst">✕</button></li>`).join('')
    : '<li class="muted">Nav piezīmju. Iezīmē tekstu un spied “Piezīme”.</li>';
}
$('#toggle-notes').onclick = () => { $('#notes-panel').hidden = !$('#notes-panel').hidden; };
$('#notes').addEventListener('click', async e => {
  const del = e.target.closest('[data-ndel]');
  if (del) {
    const n = state.notes.find(x => x.id === +del.dataset.ndel);
    await notesDB.del(n.id);
    try { await state.engine?.removeHighlight(n.cfi); } catch {}
    renderNotes();
    return;
  }
  const li = e.target.closest('[data-note]');
  if (!li) return;
  const n = state.notes.find(x => x.id === +li.dataset.note);
  if (n) { await state.engine?.goTo(n.cfi); status(`→ ${n.chapter || n.cfi}`); }
});

// ---------- navigation ----------
function onTap(x) {
  if (selBtn.style.display === 'inline-flex') return; // a tap that dismisses a selection is not a page turn
  const w = innerWidth;
  if (x < w * 0.3) state.engine?.prev();
  else if (x > w * 0.7) state.engine?.next();
}
function onKey(e) {
  if ($('#sheet')?.classList.contains('open')) return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); state.engine?.prev(); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); state.engine?.next(); }
}
document.addEventListener('keydown', onKey);
function onSwipe(dir) {
  if (selBtn.style.display === 'inline-flex') return;
  if (dir === 'next') state.engine?.next(); else state.engine?.prev();
}
// taps on the reader outside the book iframe (margins/gaps); touches inside the iframe are handled by the
// engine adapters (events do not bubble out of an iframe).
attachGestures($('#viewer'), { onTap, onSwipe: engineName === 'epubjs' ? onSwipe : null, getSelection: () => document.getSelection() });
// (foliate's paginator handles swipes itself, also on its margins)

let relocTimer;
function onRelocate({ cfi, chapter, fraction }) {
  status(`${chapter || ''}${fraction != null ? ` · ${Math.round(fraction * 100)}%` : ''}`);
  state.location = { cfi, chapter, fraction };
  clearTimeout(relocTimer);
  relocTimer = setTimeout(() => kv.set(`epub:loc:${engineName}:${state.bookId}`, cfi), 300);
}

// ---------- font size ----------
async function setFont(pct) {
  state.font = Math.max(60, Math.min(250, pct));
  await kv.set(FONT_KEY, state.font);
  state.engine?.setFontSize(state.font);
  toast(`Burtu izmērs ${state.font}%`, 1000);
}
$('#font-dec').onclick = () => setFont(state.font - 10);
$('#font-inc').onclick = () => setFont(state.font + 10);

// ---------- open ----------
$('#pick').addEventListener('change', async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const id = `epub:${Date.now()}`;
  status(`Saglabā ${f.name}…`);
  try {
    await store.put(id, f, (w, t) => status(`Saglabā ${f.name}: ${Math.round(100 * w / (t || 1))}%`));
    await kv.set('epub:current', id);
    location.reload(); // simplest way to swap books with both engines
  } catch (err) {
    status('Kļūda saglabājot: ' + err.message);
  }
});

async function openBook(id) {
  const m = await store.meta(id);
  if (!m) { status('Grāmata nav atrasta krātuvē'); return; }
  state.bookId = id;
  const raw = await store.getFile(id);
  const file = new File([raw], m.name || 'book.epub', { type: 'application/epub+zip' });
  status(`Atver ${m.name} ar ${engineName}…`);
  const lastCfi = await kv.get(`epub:loc:${engineName}:${id}`);
  await loadNotes();
  const mod = engineName === 'foliate' ? await import('./epub-foliate.js') : await import('./epub-epubjs.js');
  const t0 = performance.now();
  state.engine = await mod.open($('#viewer'), file, {
    lastCfi, font: state.font, hideScans: state.hideScans, onSelection, onRelocate, onTap, onSwipe, onKey,
    highlights: () => state.notes.map(n => n.cfi),
  });
  state.openMs = Math.round(performance.now() - t0);
  $('#title').textContent = state.engine.title || m.name;
  for (const n of state.notes) { try { await state.engine.addHighlight(n.cfi); } catch (e) { console.warn('highlight', e); } }
  renderNotes();
  document.body.dataset.ready = '1';
}

// "Slēpt lapu skenējumus" (foliate only): hide full-page scan images in IA abbyy2epub books
const scansBtn = $('#hide-scans');
function renderScansBtn() { scansBtn.textContent = state.hideScans ? '🖼 slēpti' : '🖼 rādīti'; scansBtn.setAttribute('aria-pressed', String(state.hideScans)); }
if (engineName === 'foliate') {
  scansBtn.hidden = false;
  scansBtn.onclick = async () => {
    state.hideScans = !state.hideScans;
    await kv.set(SCANS_KEY, state.hideScans);
    renderScansBtn();
    state.engine?.setHideScans?.(state.hideScans);
  };
}

(async () => {
  state.font = (await kv.get(FONT_KEY)) ?? 100;
  state.hideScans = !!(await kv.get(SCANS_KEY));
  renderScansBtn();
  const id = await kv.get('epub:current');
  if (id) {
    try { await openBook(id); }
    catch (e) { console.error(e); status(`Kļūda (${engineName}): ${e.message}`); document.body.dataset.error = e.message; }
  } else {
    renderNotes();
    document.body.dataset.ready = '1';
  }
})();
