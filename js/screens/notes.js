// Notes of one source (#/notes/<id>) – makets/Notes.dc.html, for ebooks and audiobooks.
// Grouped by chapter (sorted by place) or newest first (sorted by time); tap = jump to the place;
// swipe left or long press = Rediģēt / Dzēst (soft delete). Export bar: Obsidian Markdown (share sheet / download),
// JSON, obsidian:// URL, copy (js/export.js).
import { $, esc, fmtTime, toast, icon } from '../ui.js';
import { sources, files as filesDB, annotations, settings } from '../db.js';
import { compare as compareCFI } from '../../vendor/foliate-js/epubcfi.js';
import { noteSheet, actionSheet } from '../note-sheet.js';
import { routeFor } from './library.js';
import { confirmSheet, copyText } from '../ui.js';
import * as X from '../export.js';

const exportIcon = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M7 8l5-5 5 5M5 14v5a2 2 0 002 2h10a2 2 0 002-2v-5"/></svg>';
const LONG_PRESS_MS = 500;
const SWIPE_PX = 60;

export function when(iso) {
  const d = new Date(iso), now = new Date();
  const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (diff === 0) return `šodien ${hm}`;
  if (diff === 1) return 'vakar';
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear() !== now.getFullYear() ? d.getFullYear() : ''}`;
}

export async function mount(el, route) {
  const src = await sources.get(route.id);
  if (!src) throw new Error('Avots nav atrasts');
  const audio = src.kind === 'audiobook';
  const files = audio ? await filesDB.bySource(src.id) : [];
  const fileStart = i => files.slice(0, i).reduce((n, f) => n + (f.durationSec ?? 0), 0);
  const absOf = n => fileStart(n.pos?.file ?? 0) + (n.pos?.t ?? 0);
  // audiobook chapters [{title, abs}] (0.1.0 records: {title, file, start})
  const chapters = audio ? (src.chapters ?? []).map(c => ({ title: c.title, abs: c.abs ?? (c.file != null ? fileStart(c.file) + (c.t ?? 0) : c.start ?? 0) })).sort((a, b) => a.abs - b.abs) : [];
  const chapterIdx = abs => { let i = 0; chapters.forEach((c, k) => { if (c.abs <= abs + 0.001) i = k; }); return i; };
  const back = src.removedAt ? ['#/library', 'Bibliotēka'] : [routeFor(src), audio ? 'Atskaņotājs' : 'Lasītājs'];
  let sort = (await settings.get('notesSort')) || 'place';
  let list = [];

  const byPlace = (a, b) => {
    if (audio) return absOf(a) - absOf(b);
    try { return compareCFI(a.pos, b.pos); } catch { return 0; }
  };
  const groupTitle = n => {
    if (audio) {
      if (chapters.length > 1) { const i = chapterIdx(absOf(n)); return `${i + 1}. nodaļa · ${chapters[i].title}`; }
      return n.chapter || files[n.pos?.file]?.title || '';
    }
    return n.chapter || '';
  };
  // ebook location: print page when known; the chapter only when the list is not grouped by chapter already
  const where = n => audio ? fmtTime(absOf(n)) : n.page ? `lpp. ${n.page}` : sort === 'time' ? (n.chapter || '') : '';
  const href = n => src.removedAt ? null : audio ? `${routeFor(src)}?at=${n.pos.file}:${n.pos.t.toFixed(2)}` : `${routeFor(src)}?at=${encodeURIComponent(n.pos)}`;

  function card(n) {
    const h = href(n);
    const tag = h ? `a href="${h}"` : 'div';
    const loc = audio ? `<span class="note-time">${icon.play}${where(n)}</span>` : `<span class="note-loc">${esc(where(n))}</span>`;
    return `<${tag} class="note-card${n.type === 'highlight' && !n.comment ? ' is-highlight' : ''}" data-id="${esc(n.id)}">
      <div class="note-head">${loc}<span class="note-date">${when(n.createdAt)}</span></div>
      ${!audio && n.quote ? `<blockquote class="note-quote">${esc(n.quote.slice(0, 600))}</blockquote>` : ''}
      ${n.comment ? `<div class="note-text">${esc(n.comment)}</div>` : ''}
      ${n.tags?.length ? `<div class="note-tags">${n.tags.map(t => `<span>#${esc(t)}</span>`).join('')}</div>` : ''}
    </${h ? 'a' : 'div'}>`;
  }

  async function render() {
    list = await annotations.bySource(src.id);
    const sorted = sort === 'time' ? [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) : [...list].sort(byPlace);
    let html = '';
    if (sort === 'place') {
      let cur = null;
      for (const n of sorted) {
        const g = groupTitle(n);
        if (g !== cur) { cur = g; if (g) html += `<div class="section-title">${esc(g)}</div>`; }
        html += card(n);
      }
    } else html = sorted.map(card).join('');
    el.innerHTML = `
      <div class="nav-row"><a class="back-link" href="${back[0]}">${icon.back}${back[1]}</a>
        <button type="button" class="link-btn" id="sort-btn" data-sort="${sort}" aria-label="Kārtot (${sort === 'place' ? 'pēc vietas' : 'pēc laika'})">Kārtot</button></div>
      <header class="page-head"><h1>Piezīmes · ${list.length}</h1><div class="page-sub">${esc(src.title)}${src.removedAt ? ' · izdzēsts no bibliotēkas' : ''}</div>
        ${list.length ? `<div class="sort-hint" id="sort-hint">${sort === 'place' ? 'Pēc vietas' : 'Jaunākās vispirms'}</div>` : ''}</header>
      <div class="notes-list" id="notes-list">${list.length ? html
        : `<p class="muted empty-notes">Vēl nav piezīmju. ${audio ? 'Atskaņotājā spied “Piezīme šajā vietā”.' : 'Lasītājā iezīmē tekstu un spied “Izcelt” vai “Piezīme”.'}</p>`}</div>
      <div class="export-bar">
        <button type="button" class="primary" id="export-btn">${exportIcon}Eksportēt uz Obsidian</button>
        <div class="export-path" id="export-path">→ ${esc(X.obsidianPath(src))}</div>
        <div class="export-actions"><button type="button" class="link-btn" id="export-json">JSON</button>
          <button type="button" class="link-btn" id="export-obsidian">Atvērt Obsidian</button>
          <button type="button" class="link-btn" id="export-copy">Kopēt</button></div>
        <div class="export-note" id="export-note">${src.lastExportedAt ? `Eksportēts: ${when(src.lastExportedAt)}` : 'Vēl nav eksportēts'}</div>
      </div>`;
    $('#sort-btn', el).onclick = async () => {
      const v = await actionSheet({ title: 'Kārtot', actions: [{ label: `Pēc vietas${sort === 'place' ? ' ✓' : ''}`, value: 'place' }, { label: `Pēc laika${sort === 'time' ? ' ✓' : ''}`, value: 'time' }] });
      if (!v || v === sort) return;
      sort = v; await settings.set('notesSort', v); render();
    };
    for (const c of el.querySelectorAll('.note-card')) attachCardGestures(c);
    $('#export-btn', el).onclick = () => exportMd();
    $('#export-json', el).onclick = () => exportJson();
    $('#export-obsidian', el).onclick = () => openObsidian();
    $('#export-copy', el).onclick = async () => { if (await copyText(await markdown())) { await recordExport(); toast('Markdown nokopēts'); } else toast('Neizdevās nokopēt'); };
  }

  // ---------- export (phase 5) ----------
  const allNotes = () => annotations.bySource(src.id);
  const markdown = async () => X.toMarkdown({ src, notes: await allNotes(), files, base: X.appBase() });
  async function recordExport() {
    const at = new Date().toISOString(), path = X.obsidianPath(src);
    Object.assign(src, await sources.update(src.id, s => { s.obsidianPath = path; s.lastExportedAt = at; }));
    const n = $('#export-note', el); if (n) n.textContent = `Eksportēts: ${when(at)}`;
  }
  async function exportMd() {
    const r = await X.shareOrDownload(X.fileName(src), await markdown(), 'text/markdown');
    if (r === 'cancelled') return;
    await recordExport();
    toast(r === 'shared' ? 'Eksportēts' : `Lejupielādēts: ${X.fileName(src)}`);
  }
  async function exportJson() {
    const json = JSON.stringify(X.toJSON({ src, notes: await allNotes(), files }), null, 2);
    const r = await X.shareOrDownload(X.fileName(src).replace(/\.md$/, '.json'), json, 'application/json');
    if (r !== 'cancelled') toast(r === 'shared' ? 'JSON eksportēts' : 'JSON lejupielādēts');
  }
  async function openObsidian() {
    const url = X.obsidianUrl({ vault: (await settings.get('obsidianVault')) || 'Max', path: X.obsidianPath(src), md: await markdown() });
    if (url.length > X.OBSIDIAN_URL_WARN) {
      const r = await confirmSheet({ title: 'Piezīmes ir par garu saitei', text: `Saite būtu ${Math.round(url.length / 1024)} KB – iOS to var nepieņemt. Ieteicams “Eksportēt uz Obsidian” (Kopīgot → Saglabāt failos).`, confirm: 'Kopīgot failu' });
      if (r.ok) exportMd();
      return;
    }
    await recordExport();
    (window.__folioOpenUrl ?? (u => { location.href = u; }))(url); // tests stub the hand-off
  }
  el.folioExport = { markdown, openObsidian }; // tests

  async function actions(id) {
    const n = list.find(x => x.id === id); if (!n) return;
    const v = await actionSheet({ actions: [{ label: 'Rediģēt', value: 'edit' }, { label: 'Dzēst', value: 'delete', danger: true }] });
    if (v === 'edit') {
      const r = await noteSheet({ title: 'Rediģēt piezīmi', quote: audio ? '' : n.quote, where: audio ? where(n) : '', comment: n.comment, tags: n.tags ?? [] });
      if (!r) return;
      await annotations.update(n.id, { comment: r.comment, tags: r.tags, ...(audio ? {} : { type: r.comment || r.tags.length ? 'note' : 'highlight' }) });
      toast('Piezīme saglabāta');
      render();
    } else if (v === 'delete') {
      await annotations.remove(n.id); // soft delete
      toast('Piezīme izdzēsta');
      render();
    }
  }
  el.folioNoteActions = actions; // tests

  // swipe left / long press → actions; a tap (click) follows the link
  function attachCardGestures(c) {
    let st = null, timer = null, suppress = false;
    const reset = () => { clearTimeout(timer); c.style.transform = ''; c.classList.remove('swiping'); st = null; };
    c.addEventListener('pointerdown', e => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      suppress = false;
      st = { x: e.clientX, y: e.clientY, id: e.pointerId, swiping: false };
      timer = setTimeout(() => { if (!st) return; suppress = true; reset(); navigator.vibrate?.(10); actions(c.dataset.id); }, LONG_PRESS_MS);
    });
    c.addEventListener('pointermove', e => {
      if (!st || e.pointerId !== st.id) return;
      const dx = e.clientX - st.x, dy = e.clientY - st.y;
      if (!st.swiping) {
        if (Math.abs(dx) > 10 || Math.abs(dy) > 10) clearTimeout(timer);
        if (dx < -10 && Math.abs(dx) > 1.5 * Math.abs(dy)) { st.swiping = true; c.classList.add('swiping'); try { c.setPointerCapture(e.pointerId); } catch {} }
        else return;
      }
      st.dx = Math.max(-110, Math.min(0, dx));
      c.style.transform = `translateX(${st.dx}px)`;
    });
    const end = e => {
      if (!st || e.pointerId !== st.id) return;
      const swiped = st.swiping && (st.dx ?? 0) <= -SWIPE_PX;
      if (st.swiping) suppress = true;
      reset();
      if (swiped) actions(c.dataset.id);
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', e => { if (st?.id === e.pointerId) reset(); });
    c.addEventListener('click', e => { if (suppress) { e.preventDefault(); e.stopPropagation(); suppress = false; } }, true);
    c.addEventListener('contextmenu', e => { e.preventDefault(); if (!suppress) { suppress = true; clearTimeout(timer); actions(c.dataset.id); } });
  }

  await render();
}
