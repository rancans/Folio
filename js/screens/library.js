// Library (start screen) – follows makets/Main.dc.html.
import { $, esc, toast, confirmSheet, icon, fmtDuration, describeError } from '../ui.js';
import { sources, annotations, files as filesDB } from '../db.js';
import * as X from '../export.js';
import * as drafts from '../drafts.js';
import { importFiles, deleteSource } from '../import.js';
import { engine, open as openAudio, toggle, unload } from '../audio-engine.js';
import { coverColor } from './mini-player.js';
import { backupReminder, daysWord, snoozeUntil, runBackup } from '../backup.js';
import { settings } from '../db.js';
import { fmtTime } from '../ui.js';

const one = n => n % 10 === 1 && n % 100 !== 11;
/** "3 jaunas" badge: notes not exported yet (0.7.0) */
const newBadge = n => n ? `<span class="new-badge" role="img" aria-label="${n} ${one(n) ? 'jauna piezīme, nav eksportēta' : 'jaunas piezīmes, nav eksportētas'}"><i></i>${n} ${one(n) ? 'jauna' : 'jaunas'}</span>` : '';

const FILTERS = [['all', 'Visi'], ['book', 'Grāmatas'], ['audio', 'Audio'], ['video', 'Video']];
const SECTION = { all: 'Visi avoti', book: 'Grāmatas', audio: 'Audio', video: 'Video' };
const inFilter = (s, f) => f === 'all' || (f === 'book' && (s.kind === 'ebook' || s.kind === 'pdf')) || (f === 'audio' && s.kind === 'audiobook') || (f === 'video' && s.kind === 'youtube');
const fold = s => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const KIND_LABEL = { ebook: 'EPUB', pdf: 'PDF', audiobook: 'Audio', youtube: 'Video' };
/** PDF notes in place order: page, then top of the first highlighted line */
export const pdfOrder = (a, b) => ((a.pos?.page ?? 0) - (b.pos?.page ?? 0)) || ((a.pos?.rects?.[0]?.[1] ?? -1) - (b.pos?.rects?.[0]?.[1] ?? -1));
/** the app route to a note's place: audio time, PDF page or EPUB CFI */
export const placeHref = (s, n) => s.kind === 'audiobook' ? `${routeFor(s)}?at=${n.pos.file}:${(+n.pos.t).toFixed(2)}`
  : s.kind === 'pdf' ? `${routeFor(s)}?page=${n.pos?.page ?? n.page ?? 1}` : `${routeFor(s)}?at=${encodeURIComponent(n.pos)}`;
export const routeFor = s => s.kind === 'audiobook' ? `#/audio/${encodeURIComponent(s.id)}` : s.kind === 'youtube' ? `#/notes/${encodeURIComponent(s.id)}` : `#/book/${encodeURIComponent(s.id)}`;

// kept while the app runs, so coming back from a book keeps the filter and search
const ui = { filter: 'all', q: '' };

function status(s) {
  const f = s.progress?.fraction;
  if (s.kind === 'youtube') return { text: 'Video · vēlāk', pct: 0 };
  if (f == null) return { text: `${KIND_LABEL[s.kind]} · jauna`, pct: 0 };
  if (f >= 0.995) return { text: `${KIND_LABEL[s.kind]} · ${s.kind === 'audiobook' ? 'noklausīta' : 'izlasīta'}`, pct: 100, done: true };
  return { text: `${KIND_LABEL[s.kind]} · ${Math.max(1, Math.floor(f * 100))}%`, pct: f * 100 };
}

export async function mount(el) {
  const urls = [];
  const coverUrl = s => { if (!s.coverBlob) return null; const u = URL.createObjectURL(s.coverBlob); urls.push(u); return u; };
  const coverHtml = (s, cls = 'cover') => {
    const u = coverUrl(s);
    return u ? `<div class="${cls} has-img"><img src="${u}" alt="" draggable="false"></div>`
      : `<div class="${cls}" style="background:${s.kind === 'youtube' ? '#1C1C1E' : coverColor(s.title)}">${s.kind === 'youtube' ? icon.video : ''}<span>${esc(s.title)}</span></div>`;
  };

  el.innerHTML = `
    <header class="lib-head">
      <h1>Bibliotēka</h1>
      <div class="lib-actions">
        <a class="icon-btn accent" href="#/settings" aria-label="Iestatījumi un rezerves kopija">${icon.gear}</a>
        <button type="button" class="add-btn" id="add-btn" aria-label="Pievienot failus">${icon.plus}</button>
      </div>
    </header>
    <input type="file" id="add-input" multiple hidden>
    <div id="lib-body"></div>
    <div id="import-progress" class="import-card" role="status" hidden></div>`;
  const input = $('#add-input', el), body = $('#lib-body', el);
  const pick = () => input.click();
  $('#add-btn', el).onclick = pick;

  let all = [], notes = [], reminder = null, importError = null, skipped = [];
  let counts = new Map(), prepared = null, pendingDrafts = [];
  // an import that failed stays on screen until dismissed (a toast is too easy to miss)
  const errorHtml = () => {
    if (!importError) return '';
    const d = describeError(importError.error);
    return `<div class="error-card" id="import-error" role="alert" data-code="${d.code}">
      <div class="error-text"><b>Neizdevās pievienot</b><p>${esc(d.title)}. ${esc(d.text)}</p>
      <p class="error-files">${importError.names.map(esc).join(', ')}</p></div>
      <button type="button" class="icon-btn" id="import-error-close" aria-label="Aizvērt kļūdas paziņojumu">✕</button></div>`;
  };
  // files with an unsupported format: listed in the same kind of card (not a toast that is easy to miss)
  const skippedHtml = () => skipped.length ? `<div class="error-card" id="import-skipped" role="alert">
      <div class="error-text"><b>Neatbalstīts formāts</b><p>Folio atver EPUB, PDF un audio (MP3, M4A, M4B).</p>
      <p class="error-files">${skipped.map(esc).join(', ')}</p></div>
      <button type="button" class="icon-btn" id="import-skipped-close" aria-label="Aizvērt paziņojumu par neatbalstītiem failiem">✕</button></div>` : '';
  const bindError = () => {
    const b = $('#import-error-close', body); if (b) b.onclick = () => { importError = null; render(); };
    const k = $('#import-skipped-close', body); if (k) k.onclick = () => { skipped = []; render(); };
  };
  async function load() {
    all = await sources.all();
    const withRemoved = await sources.all({ removed: true });
    const byId = new Map(withRemoved.map(s => [s.id, s]));
    const every = (await annotations.all()).filter(n => byId.has(n.sourceId));
    notes = every.filter(n => !n.deleted).map(n => ({ ...n, src: byId.get(n.sourceId) }));
    reminder = backupReminder({ lastBackupAt: await settings.get('lastBackupAt'), bannerUntil: await settings.get('backupBannerUntil'), notes: every, now: Date.now() });
    // notes not exported yet, per source (removed sources with kept notes too)
    const bySrc = new Map();
    for (const n of every) { if (!bySrc.has(n.sourceId)) bySrc.set(n.sourceId, []); bySrc.get(n.sourceId).push(n); }
    counts = new Map([...bySrc].map(([id, list]) => [id, X.unexported(byId.get(id), list)]).filter(([, n]) => n > 0));
    // "Eksportēt visu jauno": the Markdown is built now, so the tap can call navigator.share right away (iOS
    // only allows it directly in the tap)
    prepared = null;
    if (counts.size) {
      const builtAt = new Date(), base = X.appBase(), names = new Set();
      const items = [];
      for (const id of counts.keys()) {
        const src = byId.get(id);
        const fl = src.kind === 'audiobook' ? await filesDB.bySource(id) : [];
        let name = X.fileName(src);
        for (let k = 2; names.has(name); k++) name = X.fileName(src).replace(/\.md$/, ` (${k}).md`);
        names.add(name);
        items.push({ id, name, path: X.obsidianPath(src), md: X.toMarkdown({ src, notes: bySrc.get(id), files: fl, base, now: builtAt }) });
      }
      prepared = { items, builtAt: builtAt.toISOString(), notes: [...counts.values()].reduce((a, b) => a + b, 0) };
    }
    pendingDrafts = await drafts.all();
    render();
  }
  // ---------- note search (comment, quote, tags) ----------
  function noteHits(q) {
    if (!q) return [];
    return notes.filter(n => fold(`${n.comment} ${n.quote ?? ''} ${(n.tags ?? []).map(t => '#' + t).join(' ')}`).includes(q))
      .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')).slice(0, 50);
  }
  function noteHref(n) {
    const s = n.src;
    if (s.removedAt) return `#/notes/${encodeURIComponent(s.id)}`;
    return placeHref(s, n);
  }
  function noteHit(n, q) {
    const s = n.src;
    let where = '';
    if (s.kind === 'audiobook') {
      // time in the whole book: the chapter list knows where each file starts
      const c = (s.chapters ?? []).find(c => c.file === n.pos?.file && c.abs != null);
      where = fmtTime((c ? c.abs - (c.t ?? 0) : 0) + (n.pos?.t ?? 0));
    }
    else where = n.page ? `lpp. ${n.page}` : n.chapter || '';
    const text = n.comment || n.quote || '';
    const i = fold(text).indexOf(q);
    const snip = i > 60 ? '…' + text.slice(i - 40) : text;
    return `<a class="note-hit" href="${noteHref(n)}" data-note="${esc(n.id)}">
      <div class="nh-src">${esc(s.title)}${where ? ` · ${esc(where)}` : ''}</div>
      ${n.comment && n.quote ? `<div class="nh-quote">„${esc(n.quote.slice(0, 120))}”</div>` : ''}
      <div class="nh-text">${esc(snip.slice(0, 200))}</div>
      ${n.tags?.length ? `<div class="note-tags">${n.tags.map(t => `<span>#${esc(t)}</span>`).join('')}</div>` : ''}</a>`;
  }
  const bannerHtml = () => reminder ? `<div class="backup-banner" id="backup-banner" role="status">
      <span>${reminder.days >= 7 ? `Rezerves kopija nav taisīta ${reminder.days} ${daysWord(reminder.days)}`
        : `${reminder.count} ${one(reminder.count) ? 'piezīme nav' : 'piezīmes nav'} rezerves kopijā`}</span>
      <button type="button" class="link-btn strong" id="backup-now">Taisīt</button>
      <button type="button" class="icon-btn" id="backup-dismiss" aria-label="Paslēpt atgādinājumu">✕</button></div>` : '';

  // unfinished notes (drafts): continue at the place, or discard
  const draftsHtml = () => pendingDrafts.map(d => {
    const src = all.find(x => x.id === d.sourceId);
    const canGo = !!src || d.kind === 'edit';
    const text = (d.comment || '').trim();
    return `<div class="draft-card" data-draft="${esc(d.key)}" role="group" aria-label="Nepabeigta piezīme">
      <div class="draft-text"><b>Nepabeigta piezīme</b> · ${esc(src?.title ?? d.sourceTitle ?? '')} · ${esc(drafts.placeLabel(d))}
        ${text ? `<div class="draft-snip">${esc(text.slice(0, 120))}</div>` : ''}</div>
      <div class="draft-actions">${canGo ? `<a class="btn primary" href="${drafts.hrefFor(d)}" data-draft-go>Turpināt</a>` : ''}
        <button type="button" class="btn" data-draft-drop>Atmest</button></div></div>`;
  }).join('');
  const exportRowHtml = () => prepared ? `<div class="unexported-row" id="unexported-row">
      <span>${prepared.notes} ${one(prepared.notes) ? 'piezīme nav eksportēta' : 'piezīmes nav eksportētas'}</span>
      <button type="button" class="link-btn strong" id="export-all">Eksportēt visu jauno</button></div>` : '';

  // full render: banner, search box, filters; the results below are redrawn alone while typing (renderResults)
  function render() {
    for (const u of urls.splice(0)) URL.revokeObjectURL(u);
    if (!all.length) {
      body.innerHTML = `${errorHtml()}${skippedHtml()}${draftsHtml()}${exportRowHtml()}<div class="empty" id="empty">
        <div class="empty-icon">${icon.open}</div>
        <h2>Bibliotēka ir tukša</h2>
        <p>Pievieno EPUB vai PDF grāmatas vai audiogrāmatas (MP3, M4A, M4B). Vairāki audio faili kopā kļūst par vienu grāmatu. Faili glabājas tikai šajā ierīcē.</p>
        <button type="button" class="primary" id="empty-add">Pievienot failus</button></div>`;
      $('#empty-add', body).onclick = pick;
      bindError(); bindTop();
      return;
    }
    body.innerHTML = `${errorHtml()}${skippedHtml()}${bannerHtml()}${draftsHtml()}
      <div class="search"><label>${icon.search}
        <input type="search" id="search" placeholder="Meklēt grāmatās un piezīmēs" aria-label="Meklēt" value="${esc(ui.q)}" autocomplete="off"></label></div>
      <div class="segmented" role="group" aria-label="Filtrs">${FILTERS.map(([k, t]) =>
        `<button type="button" data-filter="${k}" aria-pressed="${ui.filter === k}">${t}</button>`).join('')}</div>
      ${exportRowHtml()}
      <div id="lib-results"></div>`;
    bindError(); bindTop();
    const search = $('#search', body);
    search.oninput = () => { ui.q = search.value; renderResults(); };
    for (const b of body.querySelectorAll('[data-filter]')) b.onclick = () => {
      ui.filter = b.dataset.filter;
      for (const x of body.querySelectorAll('[data-filter]')) x.setAttribute('aria-pressed', String(x === b));
      renderResults();
    };
    renderResults();
  }
  function bindTop() {
    const bn = $('#backup-now', body), bd = $('#backup-dismiss', body);
    if (bn) bn.onclick = async () => { const r = await runBackup(); if (r !== 'cancelled') { toast('Rezerves kopija saglabāta'); load(); } };
    if (bd) bd.onclick = async () => { await settings.set('backupBannerUntil', snoozeUntil()); reminder = null; render(); };
    const ea = $('#export-all', body);
    if (ea) ea.onclick = exportAll;
    for (const c of body.querySelectorAll('[data-draft]')) {
      const d = pendingDrafts.find(x => x.key === c.dataset.draft);
      c.querySelector('[data-draft-drop]').onclick = async () => {
        const r = await confirmSheet({ title: 'Atmest piezīmi?', text: (d.comment || '').trim().slice(0, 200) || 'Nepabeigtā piezīme pazudīs.', confirm: 'Atmest', cancel: 'Turpināt rakstīt', danger: true });
        if (!r.ok) return;
        await drafts.remove(d.key);
        pendingDrafts = pendingDrafts.filter(x => x !== d);
        render();
      };
    }
  }
  // results: continue card, note hits, tiles (the search input is not rebuilt)
  function renderResults() {
    const box = $('#lib-results', body); if (!box) return;
    for (const u of urls.splice(0)) URL.revokeObjectURL(u);
    const q = fold(ui.q.trim());
    const list = all.filter(s => inFilter(s, ui.filter) && (!q || fold(`${s.title} ${s.author}`).includes(q)))
      .sort((a, b) => (b.lastOpenedAt ?? b.addedAt).localeCompare(a.lastOpenedAt ?? a.addedAt));
    const last = all.filter(s => s.lastOpenedAt).sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt))[0];
    const hits = noteHits(q);
    box.innerHTML = `${last && !q && ui.filter === 'all' ? continueCard(last) : ''}
      ${hits.length ? `<section class="note-hits" id="note-hits"><div class="section-title">Piezīmes · ${hits.length}</div>${hits.map(n => noteHit(n, q)).join('')}</section>` : ''}
      <section class="sources">
        <div class="section-title" id="count">${SECTION[ui.filter]} · ${list.length}</div>
        ${list.length ? `<div class="grid" id="grid">${list.map(tile).join('')}</div>` : '<p class="muted none">Nekas nav atrasts</p>'}
      </section>`;
    const cont = $('#continue-btn', box);
    if (cont) cont.onclick = async () => {
      if (last.kind !== 'audiobook') { location.hash = routeFor(last); return; }
      if (engine.state.source?.id !== last.id) await openAudio(last.id, { autoplay: true }); else await toggle();
    };
    wireLongPress();
  }

  // ---------- "Eksportēt visu jauno": every source with new notes, one share sheet ----------
  function exportAll() {
    const p = prepared; if (!p) return;
    const fileList = p.items.map(i => new File([i.md], i.name, { type: 'text/markdown' }));
    const done = async how => {
      for (const i of p.items) await sources.update(i.id, s => { s.lastExportedAt = p.builtAt; s.obsidianPath = i.path; });
      toast(how === 'shared' ? `Eksportēti ${p.items.length} faili` : `Lejupielādēti ${p.items.length} faili`);
      load();
    };
    const download = async () => {
      for (const f of fileList) {
        const url = URL.createObjectURL(f), a = document.createElement('a');
        a.href = url; a.download = f.name; a.style.display = 'none';
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        await new Promise(r => setTimeout(r, 400)); // one at a time, or the browser drops some
      }
      done('downloaded');
    };
    let can = false;
    try { can = !!navigator.canShare?.({ files: fileList }); } catch {}
    if (!can) { download(); return; }
    // called synchronously in the tap: iOS refuses share() after an await
    navigator.share({ files: fileList, title: 'Folio piezīmes' }).then(() => done('shared'), e => {
      if (e?.name === 'AbortError') return; // cancelled: nothing is marked as exported
      console.warn('share failed, downloading', e); download();
    });
  }
  el.folioExportAll = exportAll; // tests

  function continueCard(s) {
    const st = status(s);
    let sub;
    if (s.kind === 'audiobook') {
      const rem = s.durationSec && s.progress?.fraction != null ? s.durationSec * (1 - s.progress.fraction) : null;
      sub = [s.progress?.label, rem != null ? `atlikušas ${fmtDuration(rem)}` : null].filter(Boolean).join(' · ') || s.author;
    } else sub = [s.progress?.label, s.progress?.fraction != null ? `${Math.floor(s.progress.fraction * 100)}%` : null].filter(Boolean).join(' · ') || s.author;
    const playing = engine.state.source?.id === s.id && !engine.audio.paused;
    const btn = s.kind === 'audiobook' ? (playing ? icon.pause : icon.play) : icon.open;
    return `<div class="section-title">Turpināt</div>
      <div class="continue" id="continue" data-id="${esc(s.id)}">
        <a class="continue-main" href="${routeFor(s)}">${coverHtml(s, 'continue-cover')}
        <div class="continue-text"><div class="continue-title">${esc(s.title)}</div>
          <div class="continue-sub">${esc(sub)}</div>${newBadge(counts.get(s.id))}
          <div class="bar"><div style="width:${st.pct}%"></div></div></div></a>
        <button type="button" class="round-btn" id="continue-btn" aria-label="${s.kind === 'audiobook' ? (playing ? 'Pauze' : 'Atskaņot') : 'Lasīt'}">${btn}</button>
      </div>`;
  }

  function tile(s) {
    const st = status(s);
    const k = s.kind === 'audiobook' ? icon.headphones : s.kind === 'youtube' ? '' : icon.book;
    const n = counts.get(s.id) ?? 0;
    return `<a class="tile" href="${routeFor(s)}" data-id="${esc(s.id)}" data-kind="${s.kind}" aria-label="${esc(s.title)}${s.author ? ', ' + esc(s.author) : ''}${n ? `, ${n} ${one(n) ? 'jauna piezīme' : 'jaunas piezīmes'}` : ''}">
      ${coverHtml(s)}${newBadge(n)}
      <div class="bar thin${st.done ? ' done' : ''}">${st.pct ? `<div style="width:${st.pct}%"></div>` : ''}</div>
      <div class="tile-meta">${k}${st.text}</div></a>`;
  }

  // long press (or right click) on a tile → delete
  function wireLongPress() {
    for (const t of body.querySelectorAll('#lib-results .tile, #lib-results .continue')) {
      let timer = null, x0 = 0, y0 = 0, fired = false;
      const cancel = () => { clearTimeout(timer); timer = null; };
      t.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        fired = false; x0 = e.clientX; y0 = e.clientY;
        timer = setTimeout(() => { fired = true; timer = null; askDelete(t.dataset.id); }, 550);
      });
      t.addEventListener('pointermove', e => { if (timer && Math.hypot(e.clientX - x0, e.clientY - y0) > 10) cancel(); });
      t.addEventListener('pointerup', cancel);
      t.addEventListener('pointercancel', cancel);
      t.addEventListener('click', e => { if (fired) { e.preventDefault(); e.stopPropagation(); fired = false; } }, true);
      t.addEventListener('contextmenu', e => { e.preventDefault(); cancel(); if (!fired) askDelete(t.dataset.id); fired = false; });
    }
  }

  async function askDelete(id) {
    const s = all.find(x => x.id === id);
    if (!s) return;
    const n = (await annotations.bySource(id)).length;
    const r = await confirmSheet({
      title: `Dzēst “${s.title}”?`,
      text: n ? `Faili tiks izdzēsti no šīs ierīces. ${n === 1 ? '1 piezīme paliks' : `${n} piezīmes paliks`}, ja vien neizvēlies dzēst arī tās.` : 'Faili tiks izdzēsti no šīs ierīces.',
      confirm: 'Dzēst', danger: true,
      check: n ? { label: 'Dzēst arī piezīmes', checked: false } : null,
    });
    if (!r.ok) return;
    if (engine.state.source?.id === id) unload();
    await deleteSource(id, { keepNotes: !r.checked });
    toast('Izdzēsts');
    await load();
  }

  // ---------- adding files ----------
  const prog = $('#import-progress', el);
  input.onchange = async () => {
    const picked = [...input.files];
    input.value = '';
    if (!picked.length) return;
    prog.hidden = false;
    skipped = [];
    const show = p => {
      prog.innerHTML = `<div class="import-row"><b>Pievieno ${p.step}/${p.steps}</b><span>${Math.round(p.fraction * 100)}%</span></div>
        <div class="import-name">${esc(p.name)}</div><div class="bar"><div style="width:${(p.fraction * 100).toFixed(1)}%"></div></div>`;
    };
    show({ step: 0, steps: picked.length, name: 'Nolasa informāciju…', fraction: 0 });
    try {
      const r = await importFiles(picked, show), { created, relinked, failed } = r;
      importError = failed.length ? { names: failed.flatMap(f => f.names), error: failed[0].error } : null;
      if (relinked) toast(`Pievienots: ${created[0]?.title ?? ''} · atjaunotas ${relinked} piezīmes`, 3000);
      else if (created.length) toast(created.length === 1 ? `Pievienots: ${created[0].title}` : `Pievienoti ${created.length} avoti`);
      skipped = r.skipped;
    } catch (e) {
      console.error(e);
      importError = { names: picked.map(f => f.name), error: e };
    }
    prog.hidden = true;
    await load();
  };

  const offs = ['state', 'source'].map(t => engine.on(t, () => { const c = $('#continue-btn', body); if (c) renderResults(); }));
  await load();
  return () => { offs.forEach(f => f()); for (const u of urls) URL.revokeObjectURL(u); };
}
