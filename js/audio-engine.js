// Audiobook playback engine: one <audio> element for the whole app, so playback continues while the user
// moves between screens (library ↔ player ↔ notes). Adapted from the phase-0 R1 test:
//   - files of a source play as one playlist; the next file's object URL is prepared in advance and swapped
//     synchronously in `ended` (needed for continuation on a locked iPhone screen)
//   - Media Session: lock-screen metadata, play/pause, ±15/30 s, previous/next file, seekto
//   - position = {file, t} saved to sources.progress every 5 s while playing and on pause/seek/hide
import * as store from './store.js';
import { sources, files as filesDB, settings } from './db.js';
import { mimeFor } from './import.js';

export const RATES = [0.8, 0.9, 1, 1.1, 1.2, 1.25, 1.3, 1.4, 1.5, 1.6, 1.75, 2, 2.25, 2.5];
const audio = document.createElement('audio');
audio.preload = 'metadata';
audio.setAttribute('playsinline', '');
audio.id = 'folio-audio';
document.body.append(audio);

const ev = new EventTarget();
const state = {
  source: null,   // sources record
  files: [],      // files records in order
  idx: -1,
  urls: new Map(),
  pendingSeek: null,
  lastSaved: 0,
  coverUrl: null,
};
export const engine = { audio, state, on: (t, f) => { ev.addEventListener(t, f); return () => ev.removeEventListener(t, f); } };
const emit = t => ev.dispatchEvent(new Event(t));
window.folioAudio = engine; // tests / debugging

async function urlFor(i) {
  if (state.urls.has(i)) return state.urls.get(i);
  const f = state.files[i];
  const raw = await store.getFile(f.id, f.backend);
  // re-wrap with the right MIME type: OPFS files come back without a usable type (no byte copy)
  const url = URL.createObjectURL(new Blob([raw], { type: mimeFor(f.name, f.mime) }));
  state.urls.set(i, url);
  return url;
}
function releaseUrls(keep = []) {
  for (const [i, u] of state.urls) if (!keep.includes(i)) { URL.revokeObjectURL(u); state.urls.delete(i); }
}
async function prepareNext() {
  const n = state.idx + 1;
  if (n < state.files.length) { try { await urlFor(n); } catch (e) { console.warn('prepare next', e); } }
}

/** total duration and global position, when the file durations are known */
export function totals() {
  const d = state.files.map(f => f.durationSec ?? (f === state.files[state.idx] && isFinite(audio.duration) ? audio.duration : null));
  const known = d.every(x => x != null);
  const before = d.slice(0, Math.max(0, state.idx)).reduce((a, b) => a + (b ?? 0), 0);
  const total = known ? d.reduce((a, b) => a + b, 0) : null;
  const pos = before + (audio.currentTime || 0);
  return { total, pos, fraction: total ? pos / total : (state.files.length ? (state.idx + (audio.duration ? audio.currentTime / audio.duration : 0)) / state.files.length : 0) };
}

export async function save(reason = '') {
  const s = state.source;
  if (!s || state.idx < 0 || !isFinite(audio.currentTime)) return;
  state.lastSaved = Date.now();
  const { fraction } = totals();
  const label = state.files[state.idx]?.title ?? '';
  const updated = await sources.setProgress(s.id, { pos: { file: state.idx, t: audio.currentTime }, fraction, label, reason });
  if (updated) state.source = { ...updated, coverBlob: state.source.coverBlob };
  emit('progress');
}

async function loadFile(i, { at = 0, autoplay = false } = {}) {
  if (i < 0 || i >= state.files.length) return;
  state.idx = i;
  const url = await urlFor(i);
  releaseUrls([i, i + 1]);
  state.pendingSeek = at > 0 ? at : null;
  audio.src = url;
  updateMeta();
  emit('track');
  if (autoplay) await play();
  prepareNext();
}

/** Load a source (keeps playing if it is already the current one). at = {file, t} */
export async function open(sourceId, { at = null, autoplay = false } = {}) {
  if (state.source?.id === sourceId) {
    if (at) seekTo(at.file ?? 0, at.t ?? 0);
    if (autoplay) await play();
    return state.source;
  }
  if (state.source) { await save('switch'); audio.pause(); }
  const src = await sources.get(sourceId);
  if (!src || src.kind !== 'audiobook') throw new Error('Audiogrāmata nav atrasta');
  releaseUrls();
  state.source = src;
  state.files = await filesDB.bySource(sourceId);
  if (state.coverUrl) URL.revokeObjectURL(state.coverUrl);
  state.coverUrl = src.coverBlob ? URL.createObjectURL(src.coverBlob) : null;
  const pos = at ?? src.progress?.pos ?? { file: 0, t: 0 };
  audio.playbackRate = (await settings.get('audioRate')) ?? 1;
  await loadFile(Math.min(pos.file ?? 0, state.files.length - 1), { at: pos.t ?? 0, autoplay });
  await sources.touch(sourceId);
  emit('source');
  return src;
}

export async function play() {
  if (!state.source) return;
  try { await audio.play(); } catch (e) { console.warn('play()', e.name, e.message); }
}
export const pause = () => audio.pause();
export const toggle = () => (audio.paused ? play() : pause());
export function seekBy(sec) {
  const t = audio.currentTime + sec;
  if (t < 0 && state.idx > 0) { const prevDur = state.files[state.idx - 1].durationSec; loadFile(state.idx - 1, { at: prevDur ? Math.max(0, prevDur + t) : 0, autoplay: !audio.paused }); return; }
  audio.currentTime = Math.max(0, Math.min(audio.duration || 0, t));
}
export function seekTo(file, t) {
  if (file === state.idx) audio.currentTime = t;
  else loadFile(file, { at: t, autoplay: !audio.paused });
}
export function prevTrack() {
  if (audio.currentTime > 5 || state.idx <= 0) audio.currentTime = 0;
  else loadFile(state.idx - 1, { autoplay: !audio.paused });
}
export function nextTrack() {
  if (state.idx + 1 < state.files.length) loadFile(state.idx + 1, { autoplay: !audio.paused });
}
export async function setRate(r) {
  audio.playbackRate = r;
  await settings.set('audioRate', r);
  emit('rate');
}
/** Forget the current source (e.g. it was deleted). */
export function unload() {
  audio.pause(); audio.removeAttribute('src'); audio.load();
  releaseUrls();
  state.source = null; state.files = []; state.idx = -1;
  emit('source');
}

function updateMeta() {
  const s = state.source, f = state.files[state.idx];
  if (!('mediaSession' in navigator) || !s || !f) return;
  const art = s.coverBlob && state.coverUrl ? [{ src: state.coverUrl, sizes: '512x512', type: s.coverBlob.type || 'image/jpeg' }]
    : [192, 512].map(n => ({ src: new URL(`icons/icon-${n}.png`, location.href).href, sizes: `${n}x${n}`, type: 'image/png' }));
  navigator.mediaSession.metadata = new MediaMetadata({ title: f.title || s.title, artist: s.author || 'Folio', album: s.title, artwork: art });
}
function updatePositionState() {
  if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
  const d = audio.duration;
  if (!isFinite(d) || d <= 0) return;
  try { navigator.mediaSession.setPositionState({ duration: d, playbackRate: audio.playbackRate, position: Math.min(audio.currentTime, d) }); } catch {}
}

audio.addEventListener('loadedmetadata', async () => {
  if (state.pendingSeek != null) { audio.currentTime = state.pendingSeek; state.pendingSeek = null; }
  audio.playbackRate = (await settings.get('audioRate')) ?? 1;
  // learn durations the import could not read
  const f = state.files[state.idx];
  if (f && !f.durationSec && isFinite(audio.duration)) { f.durationSec = audio.duration; filesDB.put(f); }
  updatePositionState(); emit('time');
});
audio.addEventListener('timeupdate', () => {
  emit('time');
  if (!audio.paused && Date.now() - state.lastSaved > 5000) save('interval');
});
audio.addEventListener('play', () => { updatePositionState(); if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing'; emit('state'); });
audio.addEventListener('pause', () => { save('pause'); if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused'; emit('state'); });
audio.addEventListener('seeked', () => { updatePositionState(); save('seek'); emit('time'); });
audio.addEventListener('ratechange', () => { updatePositionState(); emit('rate'); });
audio.addEventListener('ended', () => {
  const n = state.idx + 1;
  if (n >= state.files.length) { save('end'); emit('state'); return; }
  const url = state.urls.get(n);
  if (url) {
    // synchronous switch inside the ended handler: required for locked-screen continuation on iOS
    state.idx = n; state.pendingSeek = null;
    audio.src = url;
    audio.play().catch(e => console.warn('play after ended', e));
    releaseUrls([n, n + 1]);
    updateMeta(); emit('track'); save('next');
    prepareNext();
  } else loadFile(n, { autoplay: true });
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') save('hidden'); });
window.addEventListener('pagehide', () => save('pagehide'));

if ('mediaSession' in navigator) {
  const set = (action, fn) => { try { navigator.mediaSession.setActionHandler(action, fn); } catch {} };
  set('play', () => play());
  set('pause', () => pause());
  set('seekbackward', d => seekBy(-(d?.seekOffset || 15)));
  set('seekforward', d => seekBy(d?.seekOffset || 30));
  set('previoustrack', () => prevTrack());
  set('nexttrack', () => nextTrack());
  set('seekto', d => { if (d.fastSeek && 'fastSeek' in audio) audio.fastSeek(d.seekTime); else audio.currentTime = d.seekTime; updatePositionState(); });
}
