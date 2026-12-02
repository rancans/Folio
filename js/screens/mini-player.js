// Floating mini player (library, notes, settings) – shown only while an audiobook is loaded.
import { esc, fmtTime, icon } from '../ui.js';
import { engine, toggle, totals } from '../audio-engine.js';

let box, allowed = false;
const rateText = r => `${String(Math.round(r * 100) / 100).replace('.', ',')}×`;

function render() {
  const s = engine.state.source;
  const show = allowed && !!s;
  box.hidden = !show;
  document.body.classList.toggle('has-mini', show);
  if (!show) return;
  const a = engine.audio;
  const cover = engine.state.coverUrl ? `<img src="${engine.state.coverUrl}" alt="">` : '';
  box.innerHTML = `<div class="mini-cover" style="background:${coverColor(s.title)}">${cover}</div>
    <a class="mini-text" href="#/audio/${encodeURIComponent(s.id)}"><span class="mini-title">${esc(s.title)}</span>
    <span class="mini-sub">${fmtTime(totals().pos)} · ${rateText(a.playbackRate)}</span></a>
    <button type="button" class="icon-btn mini-play" aria-label="${a.paused ? 'Atskaņot' : 'Pauze'}">${a.paused ? icon.play : icon.pause}</button>`;
  box.querySelector('.mini-play').onclick = () => toggle();
}
function tick() {
  const sub = box?.querySelector('.mini-sub');
  if (sub && engine.state.source) sub.textContent = `${fmtTime(totals().pos)} · ${rateText(engine.audio.playbackRate)}`;
}

export function init(el) {
  box = el;
  for (const t of ['source', 'state', 'track', 'rate']) engine.on(t, render);
  engine.on('time', tick);
}
export function setAllowed(on) { allowed = on; render(); }

// deterministic tile colour for books without a cover (palette from the mockup)
const PALETTE = ['#7A3E2E', '#2B3A55', '#3F5E4A', '#5B4B7A', '#8A6A2F', '#2F5D6B', '#6B2F4A', '#4A4A4F'];
export function coverColor(title = '') {
  let h = 0;
  for (const c of title) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}
