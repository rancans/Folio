// Audiobook player (#/audio/<id>[?at=<file>:<sec>]) – layout after makets/Player.dc.html.
// Phase 1: playback, chapters (= files), speed, sleep timer, notes at the current time. The furthest-position
// marker/button and chapter markers from m4b files come in phase 2.
import { $, esc, fmtTime, toast, openSheet, icon } from '../ui.js';
import { annotations } from '../db.js';
import { engine, open, toggle, seekBy, seekTo, prevTrack, nextTrack, setRate, totals, pause, play } from '../audio-engine.js';
import { coverColor } from './mini-player.js';

const SPEEDS = [1, 1.1, 1.25, 1.5, 1.75, 2, 0.8, 0.9];
const SLEEP = [0, 15, 30, 45, 60];
const rateText = r => `${String(Math.round(r * 100) / 100).replace('.', ',')}×`;
let sleep = { min: 0, timer: null, until: 0 };

export async function mount(el, route) {
  const at = route.query?.get('at');
  let atPos = null;
  if (at) { const [f, t] = at.split(':'); atPos = { file: +f || 0, t: +t || 0 }; }
  const src = await open(route.id, { at: atPos });
  const st = engine.state, a = engine.audio;
  const coverUrl = st.coverUrl;
  el.innerHTML = `
    <div class="player">
      <div class="player-top">
        <a class="icon-btn accent" href="#/library" aria-label="Atpakaļ uz bibliotēku">${icon.down}</a>
        <div class="player-chapter" id="chapter-of"></div>
        <a class="notes-link" id="notes-link" href="#/notes/${encodeURIComponent(src.id)}" aria-label="Piezīmes">${icon.bookmark}<span id="ncount">0</span></a>
      </div>
      <div class="player-cover" style="background:${coverColor(src.title)}">
        ${coverUrl ? `<img src="${coverUrl}" alt="">` : `<div class="pc-title">${esc(src.title)}</div><div class="pc-author">${esc(src.author)}</div>`}
      </div>
      <div class="player-titles"><div class="pt-chapter" id="pt-chapter"></div><div class="pt-book">${esc([src.title, src.author].filter(Boolean).join(' · '))}</div></div>
      <div class="player-seek">
        <div class="seek-wrap"><input type="range" id="seek" min="0" max="0" step="1" value="0" aria-label="Pozīcija"><div class="markers" id="markers"></div></div>
        <div class="seek-times"><span id="elapsed">00:00:00</span><span id="chapter-left"></span><span id="remaining"></span></div>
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
    <div id="ch-backdrop" class="sheet-backdrop"></div>
    <div id="ch-sheet" class="sheet toc-sheet" role="dialog" aria-label="Saturs">
      <div class="grab"></div><div class="row"><h3 class="grow" style="margin:0">Saturs</h3><button type="button" id="ch-close">Aizvērt</button></div>
      <ul class="list toc-list" id="ch-list"></ul>
    </div>`;

  let notes = await annotations.bySource(src.id);
  const seek = $('#seek', el);
  let seeking = false;
  const fileStart = i => st.files.slice(0, i).reduce((n, f) => n + (f.durationSec ?? 0), 0);

  function renderStatic() {
    const n = st.files.length;
    $('#chapter-of', el).textContent = n > 1 ? `${st.idx + 1}. nodaļa no ${n}` : '';
    $('#pt-chapter', el).textContent = st.files[st.idx]?.title ?? src.title;
    $('#chapters-n', el).textContent = n === 1 ? '1 fails' : `${n} nodaļas`;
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
    const { total, pos } = totals();
    const useTotal = total != null;
    const max = useTotal ? total : (a.duration || 0);
    const v = seeking ? +seek.value : (useTotal ? pos : a.currentTime);
    if (!seeking) { seek.max = Math.max(1, Math.floor(max)); seek.value = Math.floor(v); }
    seek.style.setProperty('--p', `${max ? (100 * v / max) : 0}%`);
    $('#elapsed', el).textContent = fmtTime(v);
    const left = (a.duration || 0) - a.currentTime;
    $('#chapter-left', el).textContent = st.files.length > 1 && isFinite(left) ? `nodaļā −${fmtTime(left).replace(/^00:/, '')}` : '';
    $('#remaining', el).textContent = `−${fmtTime(max - v)}`;
    $('#sleep-val', el).textContent = sleep.min ? `${Math.max(1, Math.ceil((sleep.until - Date.now()) / 60000))} min` : 'Izslēgts';
  }
  function renderMarkers() {
    const { total } = totals();
    const box = $('#markers', el);
    if (!total) { box.innerHTML = ''; return; }
    box.innerHTML = notes.map(n => `<i style="left:${(100 * (fileStart(n.pos.file) + n.pos.t) / total).toFixed(2)}%"></i>`).join('');
  }

  seek.addEventListener('input', () => { seeking = true; renderTime(); });
  seek.addEventListener('change', () => {
    seeking = false;
    const v = +seek.value;
    if (totals().total == null) { a.currentTime = v; return; }
    let i = 0;
    while (i < st.files.length - 1 && v >= fileStart(i + 1)) i++;
    seekTo(i, v - fileStart(i));
  });
  $('#play', el).onclick = () => toggle();
  $('#back15', el).onclick = () => seekBy(-15);
  $('#fwd30', el).onclick = () => seekBy(30);
  $('#prev', el).onclick = () => prevTrack();
  $('#next', el).onclick = () => nextTrack();
  $('#rate', el).onclick = () => { const i = SPEEDS.indexOf(a.playbackRate); setRate(SPEEDS[(i + 1) % SPEEDS.length]); };
  $('#sleep', el).onclick = () => {
    const i = SLEEP.indexOf(sleep.min), min = SLEEP[(i + 1) % SLEEP.length];
    clearTimeout(sleep.timer);
    sleep = { min, until: Date.now() + min * 60000, timer: min ? setTimeout(() => { pause(); sleep = { min: 0, timer: null, until: 0 }; }, min * 60000) : null };
    if (min) toast(`Apturēs pēc ${min} min`); else toast('Miega taimeris izslēgts');
    renderTime();
  };
  $('#note', el).onclick = async () => {
    const wasPlaying = !a.paused;
    pause();
    const pos = { file: st.idx, t: a.currentTime };
    const text = await openSheet({ title: `Piezīme · ${fmtTime(totals().pos)}`, quote: st.files[st.idx]?.title ?? '' });
    if (text !== null) {
      notes.push(await annotations.add({ sourceId: src.id, type: 'note', pos, comment: text, chapter: st.files[pos.file]?.title ?? '' }));
      toast('Piezīme saglabāta');
      renderStatic();
    }
    if (wasPlaying) play();
  };
  // chapters (= files in phase 1)
  const chSheet = $('#ch-sheet', el), chBack = $('#ch-backdrop', el);
  const closeCh = () => { chSheet.classList.remove('open'); chBack.classList.remove('open'); };
  $('#chapters', el).onclick = () => {
    $('#ch-list', el).innerHTML = st.files.map((f, i) => `<li data-i="${i}" class="${i === st.idx ? 'current' : ''}"><span class="grow">${esc(f.title || f.name)}</span>
      <span class="muted">${f.durationSec ? fmtTime(f.durationSec) : ''}</span></li>`).join('');
    chSheet.classList.add('open'); chBack.classList.add('open');
  };
  $('#ch-list', el).onclick = e => { const li = e.target.closest('[data-i]'); if (!li) return; closeCh(); seekTo(+li.dataset.i, 0); };
  $('#ch-close', el).onclick = closeCh;
  chBack.onclick = closeCh;

  const offs = [
    engine.on('time', renderTime), engine.on('state', renderState),
    engine.on('track', () => { renderStatic(); renderTime(); }), engine.on('rate', renderStatic),
  ];
  renderStatic(); renderState(); renderTime();
  return () => offs.forEach(f => f());
}
