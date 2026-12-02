// Library (start screen) – follows makets/Main.dc.html.
import { $, esc, toast, confirmSheet, icon, fmtDuration } from '../ui.js';
import { sources, annotations } from '../db.js';
import { importFiles, deleteSource } from '../import.js';
import { engine, open as openAudio, toggle, unload } from '../audio-engine.js';
import { coverColor } from './mini-player.js';

const FILTERS = [['all', 'Visi'], ['book', 'Grāmatas'], ['audio', 'Audio'], ['video', 'Video']];
const SECTION = { all: 'Visi avoti', book: 'Grāmatas', audio: 'Audio', video: 'Video' };
const inFilter = (s, f) => f === 'all' || (f === 'book' && (s.kind === 'ebook' || s.kind === 'pdf')) || (f === 'audio' && s.kind === 'audiobook') || (f === 'video' && s.kind === 'youtube');
const fold = s => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const KIND_LABEL = { ebook: 'EPUB', pdf: 'PDF', audiobook: 'Audio', youtube: 'Video' };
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

  let all = [];
  async function load() { all = await sources.all(); render(); }

  function render() {
    for (const u of urls.splice(0)) URL.revokeObjectURL(u);
    if (!all.length) {
      body.innerHTML = `<div class="empty" id="empty">
        <div class="empty-icon">${icon.open}</div>
        <h2>Bibliotēka ir tukša</h2>
        <p>Pievieno EPUB grāmatas vai audiogrāmatas (MP3, M4A, M4B). Vairāki audio faili kopā kļūst par vienu grāmatu. Faili glabājas tikai šajā ierīcē.</p>
        <button type="button" class="primary" id="empty-add">Pievienot failus</button></div>`;
      $('#empty-add', body).onclick = pick;
      return;
    }
    const q = fold(ui.q.trim());
    const list = all.filter(s => inFilter(s, ui.filter) && (!q || fold(`${s.title} ${s.author}`).includes(q)))
      .sort((a, b) => (b.lastOpenedAt ?? b.addedAt).localeCompare(a.lastOpenedAt ?? a.addedAt));
    const last = all.filter(s => s.lastOpenedAt).sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt))[0];
    body.innerHTML = `
      <div class="search"><label>${icon.search}
        <input type="search" id="search" placeholder="Meklēt grāmatās un piezīmēs" aria-label="Meklēt" value="${esc(ui.q)}" autocomplete="off"></label></div>
      <div class="segmented" role="group" aria-label="Filtrs">${FILTERS.map(([k, t]) =>
        `<button type="button" data-filter="${k}" aria-pressed="${ui.filter === k}">${t}</button>`).join('')}</div>
      ${last && !q && ui.filter === 'all' ? continueCard(last) : ''}
      <section class="sources">
        <div class="section-title" id="count">${SECTION[ui.filter]} · ${list.length}</div>
        ${list.length ? `<div class="grid" id="grid">${list.map(tile).join('')}</div>` : '<p class="muted none">Nekas nav atrasts</p>'}
      </section>`;
    const search = $('#search', body);
    search.oninput = () => { ui.q = search.value; const pos = search.selectionStart; render(); const s2 = $('#search', body); s2.focus(); s2.setSelectionRange(pos, pos); };
    for (const b of body.querySelectorAll('[data-filter]')) b.onclick = () => { ui.filter = b.dataset.filter; render(); };
    const cont = $('#continue-btn', body);
    if (cont) cont.onclick = async e => {
      if (last.kind !== 'audiobook') { location.hash = routeFor(last); return; }
      if (engine.state.source?.id !== last.id) await openAudio(last.id, { autoplay: true }); else await toggle();
    };
    wireLongPress();
  }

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
          <div class="continue-sub">${esc(sub)}</div>
          <div class="bar"><div style="width:${st.pct}%"></div></div></div></a>
        <button type="button" class="round-btn" id="continue-btn" aria-label="${s.kind === 'audiobook' ? (playing ? 'Pauze' : 'Atskaņot') : 'Lasīt'}">${btn}</button>
      </div>`;
  }

  function tile(s) {
    const st = status(s);
    const k = s.kind === 'audiobook' ? icon.headphones : s.kind === 'youtube' ? '' : icon.book;
    return `<a class="tile" href="${routeFor(s)}" data-id="${esc(s.id)}" data-kind="${s.kind}" aria-label="${esc(s.title)}${s.author ? ', ' + esc(s.author) : ''}">
      ${coverHtml(s)}
      <div class="bar thin${st.done ? ' done' : ''}">${st.pct ? `<div style="width:${st.pct}%"></div>` : ''}</div>
      <div class="tile-meta">${k}${st.text}</div></a>`;
  }

  // long press (or right click) on a tile → delete
  function wireLongPress() {
    for (const t of body.querySelectorAll('.tile, .continue')) {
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
    const show = p => {
      prog.innerHTML = `<div class="import-row"><b>Pievieno ${p.step}/${p.steps}</b><span>${Math.round(p.fraction * 100)}%</span></div>
        <div class="import-name">${esc(p.name)}</div><div class="bar"><div style="width:${(p.fraction * 100).toFixed(1)}%"></div></div>`;
    };
    show({ step: 0, steps: picked.length, name: 'Nolasa informāciju…', fraction: 0 });
    try {
      const { created, skipped } = await importFiles(picked, show);
      if (created.length) toast(created.length === 1 ? `Pievienots: ${created[0].title}` : `Pievienoti ${created.length} avoti`);
      if (skipped.length) toast(`Neatbalstīts formāts: ${skipped.join(', ')}`, 4000);
    } catch (e) {
      console.error(e);
      toast('Kļūda pievienojot: ' + e.message, 5000);
    }
    prog.hidden = true;
    await load();
  };

  const offs = ['state', 'source'].map(t => engine.on(t, () => { const c = $('#continue-btn', body); if (c) render(); }));
  await load();
  return () => { offs.forEach(f => f()); for (const u of urls) URL.revokeObjectURL(u); };
}
