// Audiobook player (#/audio/<id>[?at=<file>:<sec>]) – makets/Player.dc.html and NoteSheet.dc.html.
import { $, esc, fmtTime, toast, icon } from '../ui.js';
import { annotations, settings } from '../db.js';
import * as E from '../audio-engine.js';
import { showJump } from '../furthest.js';
import { tagChips, dictationHint, shake, confirmDiscard } from '../note-sheet.js';
import * as drafts from '../drafts.js';
import { coverColor } from './mini-player.js';

const { engine } = E;
const rateText = r => `${(Math.round(r * 100) / 100).toFixed(2).replace(/0$/, '').replace(/\.0$/, '').replace('.', ',')}×`;
const hms = s => fmtTime(s);
const short = s => fmtTime(s).replace(/^00:/, '');
const SLEEP_OPTIONS = [[0, 'Izslēgts'], [15, '15 min'], [30, '30 min'], [45, '45 min'], [60, '60 min'], ['chapter', 'Līdz nodaļas beigām']];
// the fade is only promised where the page can change the volume (not on iOS)
const SLEEP_FOOT = () => `${E.canFade() ? 'Pēdējās 10 sekundes skaņa pakāpeniski apklust.' : 'Atskaņošana apstāsies bez pakāpeniskas apklušanas.'} Pauze taimeri neatceļ.`;
const clock = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
const check = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>';

export async function mount(el, route) {
  const at = route.query?.get('at');
  let atPos = null;
  if (at) { const [f, t] = at.split(':'); atPos = { file: +f || 0, t: +t || 0 }; }
  const src = await E.open(route.id, { at: atPos });
  const st = engine.state, a = engine.audio;
  el.innerHTML = `
    <div class="player">
      <div class="player-top">
        <a class="icon-btn accent" href="#/library" aria-label="Atpakaļ uz bibliotēku">${icon.down}</a>
        <div class="player-chapter" id="chapter-of"></div>
        <a class="notes-link" id="notes-link" href="#/notes/${encodeURIComponent(src.id)}" aria-label="Piezīmes">${icon.bookmark}<span id="ncount">0</span></a>
      </div>
      <div class="player-cover" style="background:${coverColor(src.title)}">
        ${st.coverUrl ? `<img src="${st.coverUrl}" alt="">` : `<div class="pc-title">${esc(src.title)}</div><div class="pc-author">${esc(src.author)}</div>`}
      </div>
      <div class="player-titles"><div class="pt-chapter" id="pt-chapter"></div><div class="pt-book">${esc([src.title, src.author].filter(Boolean).join(' · '))}</div></div>
      <div class="player-seek">
        <div class="seek-wrap"><input type="range" id="seek" min="0" max="0" step="1" value="0" aria-label="Pozīcija"><div class="markers" id="markers"></div></div>
        <div class="seek-times"><span id="elapsed">00:00:00</span><span id="chapter-left"></span><span id="remaining"></span></div>
        <button type="button" class="furthest-btn" id="furthest-btn" hidden><span class="fm"></span><span id="furthest-text"></span></button>
      </div>
      <div class="player-controls">
        <button type="button" class="icon-btn" id="prev" aria-label="Iepriekšējā nodaļa">${icon.prevTrack}</button>
        <button type="button" class="skip-btn" id="back15" aria-label="Atpakaļ 15 sekundes">${icon.back15}<span>15</span></button>
        <button type="button" class="play-btn" id="play" aria-label="Atskaņot">${icon.play}</button>
        <button type="button" class="skip-btn" id="fwd30" aria-label="Uz priekšu 30 sekundes">${icon.fwd30}<span>30</span></button>
        <button type="button" class="icon-btn" id="next" aria-label="Nākamā nodaļa">${icon.nextTrack}</button>
      </div>
      <button type="button" class="note-btn" id="note">${icon.pencil}Piezīme šajā vietā</button>
      <div class="player-tiles">
        <button type="button" id="rate"><b id="rate-val"></b><span>Ātrums</span></button>
        <button type="button" id="sleep"><b id="sleep-val"></b><span>Miega taimeris</span></button>
        <button type="button" id="chapters"><b>Saturs</b><span id="chapters-n"></span></button>
      </div>
    </div>
    <div id="p-backdrop" class="sheet-backdrop"></div>

    <div id="ch-sheet" class="sheet toc-sheet" role="dialog" aria-label="Saturs">
      <div class="grab"></div><div class="sheet-head"><span></span><h3>Saturs</h3><button type="button" class="link-btn" data-close>Aizvērt</button></div>
      <ul class="list toc-list" id="ch-list"></ul>
    </div>

    <div id="speed-sheet" class="sheet" role="dialog" aria-label="Ātrums">
      <div class="grab"></div><div class="sheet-head"><span></span><h3>Ātrums</h3><button type="button" class="link-btn strong" data-close>Gatavs</button></div>
      <div class="speed-value" id="speed-value"></div>
      <div class="speed-row"><button type="button" class="round-ghost" id="speed-dec" aria-label="Lēnāk par 0,05">−</button>
        <input type="range" id="speed-range" min="${E.SPEED_MIN}" max="${E.SPEED_MAX}" step="${E.SPEED_STEP}" aria-label="Ātrums">
        <button type="button" class="round-ghost" id="speed-inc" aria-label="Ātrāk par 0,05">+</button></div>
      <div class="chips" id="speed-chips">${E.SPEED_CHIPS.map(r => `<button type="button" class="chip" data-rate="${r}">${rateText(r)}</button>`).join('')}</div>
      <p class="sheet-foot">Ātrums tiek atcerēts katrai grāmatai.</p>
    </div>

    <div id="sleep-sheet" class="sheet" role="dialog" aria-label="Miega taimeris">
      <div class="grab"></div><div class="sheet-head"><span></span><h3>Miega taimeris</h3><button type="button" class="link-btn" data-close>Aizvērt</button></div>
      <ul class="list option-list" id="sleep-list">${SLEEP_OPTIONS.map(([v, t]) => `<li><button type="button" data-sleep="${v}"><span>${t}</span><i>${check}</i></button></li>`).join('')}</ul>
      <p class="sheet-foot" id="sleep-foot">${SLEEP_FOOT()}</p>
    </div>

    <div id="note-sheet" class="sheet note-sheet" role="dialog" aria-label="Jauna piezīme">
      <div class="grab"></div>
      <div class="sheet-head"><button type="button" class="link-btn" id="note-cancel">Atcelt</button><h3>Jauna piezīme</h3><button type="button" class="link-btn strong" id="note-save">Saglabāt</button></div>
      <div class="note-time-card">${clock}
        <div class="ntc-text"><span id="note-time">00:00:00</span><span id="note-where"></span></div>
        <button type="button" class="pill-btn" id="note-minus10">−10 s</button>
        <button type="button" class="pill-btn round" id="note-preview" aria-label="Noklausīties pēdējās 10 sekundes">${icon.play}</button>
      </div>
      <label class="note-comment"><span>Komentārs</span><textarea id="note-text" rows="4"></textarea></label>
      <div class="note-tag-edit"><span>Birkas</span><div class="chips" id="note-tags"></div></div>
      ${dictationHint}
    </div>`;

  let notes = await annotations.bySource(src.id);
  const seek = $('#seek', el);
  let seeking = false;

  // ---------- rendering ----------
  function renderStatic() {
    const n = st.chapters.length, ci = E.chapterIndex();
    $('#chapter-of', el).textContent = n > 1 ? `${ci + 1}. nodaļa no ${n}` : '';
    $('#pt-chapter', el).textContent = st.chapters[ci]?.title ?? st.files[st.idx]?.title ?? src.title;
    $('#chapters-n', el).textContent = n === 1 ? '1 nodaļa' : `${n} nodaļas`;
    $('#ncount', el).textContent = notes.length;
    $('#rate-val', el).textContent = rateText(a.playbackRate);
    renderMarkers();
  }
  function renderState() {
    const b = $('#play', el);
    b.innerHTML = a.paused ? icon.play : icon.pause;
    b.setAttribute('aria-label', a.paused ? 'Atskaņot' : 'Pauze');
  }
  function renderTime() {
    const { total, pos } = E.totals();
    const useTotal = total != null;
    const max = useTotal ? total : (a.duration || 0);
    const v = seeking ? +seek.value : (useTotal ? pos : a.currentTime);
    if (!seeking) { seek.max = Math.max(1, Math.floor(max)); seek.value = Math.floor(v); }
    seek.style.setProperty('--p', `${max ? (100 * v / max) : 0}%`);
    $('#elapsed', el).textContent = hms(v);
    const { end } = E.chapterInfo();
    $('#chapter-left', el).textContent = st.chapters.length > 1 && end != null ? `nodaļā −${short(Math.max(0, end - pos))}` : '';
    $('#remaining', el).textContent = `−${hms(Math.max(0, max - v))}`;
    renderSleepValue();
    renderFurthest();
  }
  function renderSleepValue() {
    const left = E.sleepLeft();
    $('#sleep-val', el).textContent = !st.sleep ? 'Izslēgts' : st.sleep.mode === 'chapter' ? 'Nodaļas beigas' : `${Math.max(1, Math.ceil(left / 60))} min`;
  }
  function renderFurthest() {
    const f = E.furthestAbs(), b = $('#furthest-btn', el);
    const show = showJump(E.absNow(), f);
    b.hidden = !show;
    if (show) $('#furthest-text', el).textContent = `Uz tālāko vietu · ${hms(f)}`;
  }
  function renderMarkers() {
    const { total } = E.totals();
    const box = $('#markers', el);
    if (!total) { box.innerHTML = ''; return; }
    const pct = x => (100 * x / total).toFixed(2);
    const f = E.furthestAbs();
    box.innerHTML = notes.map(n => `<i class="mk-note" style="left:${pct(E.toAbs(n.pos))}%"></i>`).join('') +
      (f != null ? `<i class="mk-furthest" id="mk-furthest" style="left:${pct(f)}%" title="Tālākā vieta"></i>` : '');
  }

  // ---------- transport ----------
  seek.addEventListener('input', () => { seeking = true; renderTime(); });
  seek.addEventListener('change', () => {
    seeking = false;
    if (E.totals().total == null) { a.currentTime = +seek.value; return; }
    E.seekAbs(+seek.value);
  });
  $('#play', el).onclick = () => E.toggle();
  $('#back15', el).onclick = () => E.seekBy(-15);
  $('#fwd30', el).onclick = () => E.seekBy(30);
  $('#prev', el).onclick = () => E.prevChapter();
  $('#next', el).onclick = () => E.nextChapter();
  $('#furthest-btn', el).onclick = () => E.goToFurthest();

  // ---------- sheets ----------
  const back = $('#p-backdrop', el);
  let openSheet = null;
  function show(id) {
    hide();
    openSheet = $(id, el);
    openSheet.classList.add('open'); back.classList.add('open');
  }
  function hide() {
    if (!openSheet) return;
    const was = openSheet; openSheet = null;
    was.classList.remove('open'); back.classList.remove('open');
    if (was.id === 'note-sheet') closeNote();
    document.activeElement?.blur?.();
  }
  // the note sheet with text or tags does not close on a stray tap (drafts, 0.7.0)
  const softHide = () => { if (openSheet?.id === 'note-sheet' && noteDirty()) shake(openSheet); else hide(); };
  back.onclick = softHide;
  for (const b of el.querySelectorAll('[data-close]')) b.onclick = () => hide();

  // chapters
  $('#chapters', el).onclick = () => {
    const ci = E.chapterIndex();
    $('#ch-list', el).innerHTML = st.chapters.map((c, i) => `<li data-i="${i}" class="${i === ci ? 'current' : ''}"><span class="grow">${esc(c.title)}</span>
      <span class="muted tnum">${hms(c.abs)}</span></li>`).join('');
    show('#ch-sheet');
    $('#ch-list li.current', el)?.scrollIntoView({ block: 'center' });
  };
  $('#ch-list', el).onclick = e => { const li = e.target.closest('[data-i]'); if (!li) return; hide(); E.goToChapter(+li.dataset.i); };

  // speed
  function renderSpeed() {
    const r = a.playbackRate;
    $('#speed-value', el).textContent = rateText(r);
    $('#speed-range', el).value = r;
    for (const c of el.querySelectorAll('[data-rate]')) c.setAttribute('aria-pressed', String(Math.abs(+c.dataset.rate - r) < 0.001));
  }
  $('#rate', el).onclick = () => { renderSpeed(); show('#speed-sheet'); };
  $('#speed-range', el).oninput = e => E.setRate(+e.target.value);
  $('#speed-dec', el).onclick = () => E.setRate(a.playbackRate - E.SPEED_STEP);
  $('#speed-inc', el).onclick = () => E.setRate(a.playbackRate + E.SPEED_STEP);
  $('#speed-chips', el).onclick = e => { const c = e.target.closest('[data-rate]'); if (c) E.setRate(+c.dataset.rate); };

  // sleep
  function renderSleepSheet() {
    const cur = !st.sleep ? '0' : st.sleep.mode === 'chapter' ? 'chapter' : String(st.sleep.minutes);
    for (const b of el.querySelectorAll('[data-sleep]')) b.setAttribute('aria-pressed', String(b.dataset.sleep === cur));
    const left = E.sleepLeft();
    $('#sleep-foot', el).textContent = (st.sleep && left != null ? `Apturēs pēc ${short(left)}. ` : '') + SLEEP_FOOT();
  }
  $('#sleep', el).onclick = () => { renderSleepSheet(); show('#sleep-sheet'); };
  $('#sleep-list', el).onclick = e => {
    const b = e.target.closest('[data-sleep]'); if (!b) return;
    const v = b.dataset.sleep === 'chapter' ? 'chapter' : +b.dataset.sleep;
    E.setSleep(v);
    renderSleepSheet(); renderSleepValue();
    if (v) toast(v === 'chapter' ? 'Apturēs nodaļas beigās' : `Apturēs pēc ${v} min`); else toast('Miega taimeris izslēgts');
    hide();
  };

  // note sheet
  let note = null; // {abs, origAbs, wasPlaying, chips, createdAt}
  const noteText = () => $('#note-text', el);
  const noteDirty = () => !!note && (noteText().value.trim() !== '' || note.chips.tags.size > 0);
  // keep what is typed as a draft (one pending new note per book): text, tags and the captured time
  function keepDraft() {
    if (!note) return;
    if (!noteDirty()) { drafts.remove(src.id); return; }
    const ci = E.chapterIndex(note.abs);
    drafts.put({ key: src.id, sourceId: src.id, sourceKind: 'audiobook', sourceTitle: src.title, kind: 'new', what: 'audio', origin: 'player',
      pos: E.fromAbs(note.abs), atPos: E.fromAbs(note.origAbs), abs: note.abs, absAtOpen: note.origAbs, chapter: st.chapters[ci]?.title ?? '',
      quote: '', comment: noteText().value, tags: [...note.chips.tags], createdAt: note.createdAt });
  }
  function renderNoteTime() {
    $('#note-time', el).textContent = hms(note.abs);
    const ci = E.chapterIndex(note.abs);
    $('#note-where', el).textContent = `${st.chapters.length > 1 ? `${ci + 1}. nodaļa · ` : ''}${note.previewing ? 'klausās pēdējās 10 s' : 'atskaņošana apturēta'}`;
    $('#note-preview', el).innerHTML = note.previewing ? icon.pause : icon.play;
  }
  /** open the note sheet; with a draft: its text, tags and captured time, and no playback afterwards */
  async function openNote(draft = null) {
    if (openSheet?.id === 'note-sheet') return;
    if (!draft) draft = await drafts.get(src.id); // a pending note of this book is continued, not lost
    const wasPlaying = !draft && !a.paused;
    E.pause();
    const abs = draft?.abs ?? E.absNow();
    note = { abs, origAbs: draft?.absAtOpen ?? abs, wasPlaying, previewing: false, createdAt: draft?.createdAt ?? new Date().toISOString() };
    note.chips = tagChips($('#note-tags', el), draft?.tags ?? [], keepDraft);
    noteText().value = draft?.comment ?? '';
    renderNoteTime(); await note.chips.render();
    show('#note-sheet');
    setTimeout(() => noteText().focus(), 250);
  }
  function closeNote() {
    if (!note) return;
    const n = note; note = null;
    n.chips.destroy();
    E.stopPreview();
    if (Math.abs(E.absNow() - n.origAbs) > 0.3) E.seekAbs(n.origAbs); // the preview moved the playhead
    if (n.wasPlaying) setTimeout(() => E.play(), 50);
  }
  $('#note', el).onclick = () => openNote();
  noteText().addEventListener('input', keepDraft);
  $('#note-cancel', el).onclick = async () => {
    if (noteDirty() && !(await confirmDiscard())) { noteText().focus(); return; }
    drafts.remove(src.id);
    hide();
  };
  $('#note-minus10', el).onclick = () => { note.abs = Math.max(0, note.abs - 10); renderNoteTime(); keepDraft(); };
  $('#note-preview', el).onclick = async () => {
    if (note.previewing) { E.stopPreview(); note.previewing = false; renderNoteTime(); return; }
    note.previewing = true; renderNoteTime();
    await E.preview(note.abs, 10);
  };
  const offPreview = engine.on('state', () => { if (note?.previewing && a.paused) { note.previewing = false; renderNoteTime(); } });
  $('#note-save', el).onclick = async () => {
    await note.chips.commitPending();
    const pos = E.fromAbs(note.abs);
    const ci = E.chapterIndex(note.abs);
    notes.push(await annotations.add({ sourceId: src.id, type: 'note', pos, comment: noteText().value.trim(), tags: [...note.chips.tags], chapter: st.chapters[ci]?.title ?? '' }));
    await drafts.remove(src.id);
    notes.sort((x, y) => E.toAbs(x.pos) - E.toAbs(y.pos));
    hide();
    toast('Piezīme saglabāta');
    renderStatic();
  };

  // keyboard (iPad/Mac/PC): space = play/pause, ← 15 s back, → 30 s forward, N = new note, Esc closes a sheet
  const onKey = e => {
    if (e.key === 'Escape' && openSheet) { softHide(); return; }
    if (e.target.closest?.('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (openSheet || document.querySelector('#confirm-sheet.open, #action-sheet.open')) return;
    if (e.target.closest?.('button, a') && (e.key === ' ' || e.key === 'Enter')) return; // a focused control handles it
    if (e.key === ' ') { e.preventDefault(); E.toggle(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); E.seekBy(-15); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); E.seekBy(30); }
    else if (e.key === 'n' || e.key === 'N') { e.preventDefault(); openNote(); }
  };
  document.addEventListener('keydown', onKey);

  const offs = [
    engine.on('time', renderTime), engine.on('state', renderState),
    engine.on('track', () => { renderStatic(); renderTime(); }), engine.on('chapter', renderStatic),
    engine.on('rate', () => { renderStatic(); if (openSheet?.id === 'speed-sheet') renderSpeed(); }),
    engine.on('furthest', () => { renderMarkers(); renderFurthest(); }), engine.on('sleep', renderSleepValue),
    offPreview,
  ];
  renderStatic(); renderState(); renderTime();
  window.folioPlayer = { openNote, hide };
  // an unfinished note of this book: reopen it (from the library card) or offer it
  const pendingDraft = await drafts.get(src.id);
  if (pendingDraft) {
    if (route.query?.get('draft') === pendingDraft.key) openNote(pendingDraft);
    else toast(`Nepabeigta piezīme · ${drafts.placeLabel(pendingDraft)}`, { ms: 8000, action: { label: 'Turpināt', run: () => openNote(pendingDraft) } });
  }
  return () => { document.removeEventListener('keydown', onKey); if (note) closeNote(); offs.forEach(f => f()); };
}
