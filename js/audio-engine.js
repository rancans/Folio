// Audiobook playback engine: one <audio> element for the whole app, so playback continues while the user
// moves between screens (library ↔ player ↔ notes).
//   - files of a source play as one playlist; the next file's object URL is prepared in advance and swapped
//     synchronously in `ended` (needed for continuation on a locked iPhone screen)
//   - positions are absolute seconds in the book ("abs") where file durations are known; stored as {file, t}
//   - chapters: embedded m4b/m4a chapters, else one per file; previous/next go by chapter
//   - furthest listened position: see furthest.js (threshold from settings, default 60 s)
//   - speed per book (source.rate), sleep timer (minutes or end of chapter, 10 s fade where the browser allows)
//   - resume after a pause longer than 1 min rewinds 2 s
//   - Media Session: metadata + cover art, play/pause, −15/+30 s, chapter-aware previous/next, seekto and a
//     position state over the whole book when all durations are known
//   - position saved every 5 s while playing and on pause / visibilitychange / pagehide
import * as store from './store.js';
import { sources, files as filesDB, settings } from './db.js';
import { mimeFor } from './import.js';
import { FolioError } from './ui.js';
import * as F from './furthest.js';

export const SPEED_MIN = 0.8, SPEED_MAX = 2.5, SPEED_STEP = 0.05;
export const SPEED_CHIPS = [1, 1.25, 1.5, 1.75, 2];
const REWIND_AFTER_MS = 60_000, REWIND_SEC = 2, FADE_SEC = 10;

const audio = document.createElement('audio');
audio.preload = 'metadata';
audio.setAttribute('playsinline', '');
audio.id = 'folio-audio';
document.body.append(audio);

const ev = new EventTarget();
const state = {
  source: null,   // sources record
  files: [],      // files records in order
  chapters: [],   // [{title, file, t, abs}]
  idx: -1,
  urls: new Map(),
  pendingSeek: null,
  lastSaved: 0,
  coverUrl: null,
  artwork: null,
  run: null,          // furthest.js listening run
  furthestAbs: null,
  furthestDirty: false,
  pausedAt: 0,
  sleep: null,        // {mode: 'min'|'chapter', until?, chapter?, minutes?}
  preview: null,      // {stopAt: abs, resume: boolean} while the note sheet previews the last 10 s
};
export const engine = { audio, state, on: (t, f) => { ev.addEventListener(t, f); return () => ev.removeEventListener(t, f); } };
const emit = t => ev.dispatchEvent(new Event(t));
window.folioAudio = engine; // tests / debugging

// ---------- positions ----------
const durOf = i => state.files[i]?.durationSec ?? (i === state.idx && isFinite(audio.duration) ? audio.duration : null);
export const fileStart = i => { let n = 0; for (let k = 0; k < i; k++) n += durOf(k) ?? 0; return n; };
export const absNow = () => (state.idx < 0 ? 0 : fileStart(state.idx) + (audio.currentTime || 0));
export const toAbs = pos => fileStart(pos?.file ?? 0) + (pos?.t ?? 0);
export function fromAbs(abs) {
  let i = 0;
  while (i < state.files.length - 1 && durOf(i) != null && abs >= fileStart(i + 1)) i++;
  return { file: i, t: Math.max(0, abs - fileStart(i)) };
}
/** total duration and position (abs); total is null while some file durations are unknown */
export function totals() {
  const known = state.files.every((_, i) => durOf(i) != null);
  const total = known ? fileStart(state.files.length) : null;
  const pos = absNow();
  return { total, pos, fraction: total ? pos / total : (state.files.length ? (state.idx + (audio.duration ? audio.currentTime / audio.duration : 0)) / state.files.length : 0) };
}

// ---------- chapters ----------
function normChapters(src) {
  const list = (src.chapters?.length ? src.chapters : state.files.map((f, i) => ({ title: f.title || f.name, file: i, t: 0 })))
    .map(c => ({ title: c.title, file: c.file ?? 0, t: c.t ?? (c.abs == null && c.start != null && (c.file ?? 0) === 0 ? c.start : 0) }));
  return list.map(c => ({ ...c, abs: fileStart(c.file) + c.t })).sort((a, b) => a.abs - b.abs);
}
export function chapterIndex(abs = absNow()) {
  let k = 0;
  for (let i = 0; i < state.chapters.length; i++) if (state.chapters[i].abs <= abs + 0.25) k = i;
  return k;
}
/** {index, chapter, start, end} — end = next chapter or end of book (null if unknown) */
export function chapterInfo(abs = absNow()) {
  const i = chapterIndex(abs), c = state.chapters[i];
  const next = state.chapters[i + 1];
  return { index: i, chapter: c, start: c?.abs ?? 0, end: next ? next.abs : totals().total };
}
function refreshChapterAbs() { for (const c of state.chapters) c.abs = fileStart(c.file) + c.t; }

// ---------- object URLs ----------
async function urlFor(i) {
  if (state.urls.has(i)) return state.urls.get(i);
  const f = state.files[i];
  let raw;
  try { raw = await store.getFile(f.id, f.backend); } catch (e) { throw new FolioError('missing', e.message, { sourceId: state.source?.id }); }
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

// ---------- saving ----------
export async function save(reason = '') {
  const s = state.source;
  if (!s || state.idx < 0 || !isFinite(audio.currentTime)) return;
  state.lastSaved = Date.now();
  const { fraction } = totals();
  const label = state.chapters.length ? state.chapters[chapterIndex()]?.title ?? '' : state.files[state.idx]?.title ?? '';
  const updated = await sources.setProgress(s.id, { pos: { file: state.idx, t: audio.currentTime }, fraction, label, reason });
  if (state.furthestDirty) await saveFurthest();
  if (updated && state.source?.id === updated.id) state.source = { ...updated, furthest: state.source.furthest, coverBlob: state.source.coverBlob };
  emit('progress');
}
async function saveFurthest() {
  if (state.furthestAbs == null || !state.source) return;
  state.furthestDirty = false;
  const furthest = { pos: fromAbs(state.furthestAbs), absSec: state.furthestAbs, updatedAt: new Date().toISOString() };
  state.source.furthest = furthest;
  await sources.update(state.source.id, s => { if ((s.furthest?.absSec ?? -1) < furthest.absSec) s.furthest = furthest; });
}

// ---------- furthest tracking ----------
let threshold = 60;
const resetRun = () => { state.run = F.reset(absNow(), Date.now()); };
function trackFurthest() {
  if (audio.paused || audio.seeking || state.idx < 0) return;
  const r = F.step(state.run, { abs: absNow(), wall: Date.now(), rate: audio.playbackRate, threshold, furthest: state.furthestAbs });
  state.run = r.run;
  if (r.furthest !== state.furthestAbs) { state.furthestAbs = r.furthest; state.furthestDirty = true; emit('furthest'); }
}
export const furthestAbs = () => state.furthestAbs;

// ---------- loading ----------
async function loadFile(i, { at = 0, autoplay = false } = {}) {
  if (i < 0 || i >= state.files.length) return;
  state.idx = i;
  const url = await urlFor(i);
  releaseUrls([i, i + 1]);
  state.pendingSeek = at > 0 ? at : null;
  const ready = new Promise(res => audio.addEventListener('loadedmetadata', () => setTimeout(res, 0), { once: true }));
  audio.src = url;
  resetRun();
  updateMeta();
  emit('track');
  await Promise.race([ready, new Promise(res => setTimeout(res, 3000))]);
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
  if (src?.orphan) throw new FolioError('missing', 'Audiogrāmatas faili nav šajā ierīcē', { sourceId: src.id });
  if (!src || src.removedAt || src.kind !== 'audiobook') throw new FolioError('nosource', 'Audiogrāmata nav atrasta');
  releaseUrls();
  cancelSleep();
  state.source = src;
  state.files = await filesDB.bySource(sourceId);
  state.chapters = normChapters(src);
  state.furthestAbs = src.furthest?.absSec ?? null; // phase-1 records (fraction only) are ignored
  state.furthestDirty = false;
  state.pausedAt = 0;
  if (state.coverUrl) URL.revokeObjectURL(state.coverUrl);
  state.coverUrl = src.coverBlob ? URL.createObjectURL(src.coverBlob) : null;
  state.artwork = null;
  if (src.coverBlob) blobToDataUrl(src.coverBlob).then(u => { state.artwork = u; updateMeta(); }).catch(() => {});
  threshold = (await settings.get('furthestThresholdSec')) ?? 60;
  const pos = at ?? src.progress?.pos ?? { file: 0, t: 0 };
  audio.playbackRate = src.rate ?? (await settings.get('audioRate')) ?? 1;
  try { await loadFile(Math.min(pos.file ?? 0, state.files.length - 1), { at: pos.t ?? 0, autoplay }); }
  catch (e) { // the file is gone: nothing is loaded (no mini player for a book that cannot play)
    releaseUrls(); state.source = null; state.files = []; state.chapters = []; state.idx = -1; audio.removeAttribute('src'); audio.load?.();
    emit('source'); throw e;
  }
  await sources.touch(sourceId);
  emit('source'); emit('furthest'); emit('rate');
  return src;
}

// ---------- transport ----------
export async function play() {
  if (!state.source) return;
  // common audiobook behaviour: after a longer pause, repeat the last 2 seconds
  if (state.pausedAt && Date.now() - state.pausedAt > REWIND_AFTER_MS && audio.currentTime > 0) audio.currentTime = Math.max(0, audio.currentTime - REWIND_SEC);
  state.pausedAt = 0;
  try { await audio.play(); } catch (e) { console.warn('play()', e.name, e.message); }
}
export const pause = () => audio.pause();
export const toggle = () => (audio.paused ? play() : pause());
export function seekAbs(abs) {
  const total = totals().total;
  abs = Math.max(0, total != null ? Math.min(total - 0.05, abs) : abs);
  const p = fromAbs(abs);
  return seekTo(p.file, p.t);
}
export function seekBy(sec) { return seekAbs(absNow() + sec); }
/** resolves once the position is applied (after a file switch: once the new file's metadata has loaded) */
export async function seekTo(file, t) {
  if (file === state.idx) audio.currentTime = t;
  else await loadFile(file, { at: t, autoplay: !audio.paused });
}
/** previous chapter: back to the start of the current one if more than 3 s in */
export function prevChapter() {
  if (!state.chapters.length) { audio.currentTime = 0; return; }
  const { index, start } = chapterInfo();
  const target = absNow() - start > 3 || index === 0 ? start : state.chapters[index - 1].abs;
  seekAbs(target);
}
export function nextChapter() {
  const { index } = chapterInfo();
  const n = state.chapters[index + 1];
  if (n) seekAbs(n.abs);
}
export const goToChapter = i => { const c = state.chapters[i]; if (c) seekAbs(c.abs); };
export function goToFurthest() { if (state.furthestAbs != null) seekAbs(state.furthestAbs); }

export async function setRate(r) {
  r = Math.round(Math.min(SPEED_MAX, Math.max(SPEED_MIN, r)) * 100) / 100;
  audio.playbackRate = r;
  emit('rate');
  if (state.source) { state.source.rate = r; await sources.update(state.source.id, s => { s.rate = r; }); }
  await settings.set('audioRate', r); // default for books that have no speed of their own yet
}

// ---------- sleep timer ----------
export function setSleep(opt) {
  cancelSleep(false);
  if (opt === 'chapter') { const { index, end } = chapterInfo(); state.sleep = { mode: 'chapter', chapter: index, end }; }
  else if (opt > 0) state.sleep = { mode: 'min', minutes: opt, until: Date.now() + opt * 60_000 };
  emit('sleep');
}
/** can the page change the volume? iOS keeps audio.volume at 1 (only the hardware buttons change it) */
let volumeOk = null;
export function canFade() {
  if (volumeOk == null) { try { const t = document.createElement('audio'); t.volume = 0.5; volumeOk = Math.abs(t.volume - 0.5) < 0.01; } catch { volumeOk = false; } }
  return volumeOk;
}
function cancelSleep(notify = true) { state.sleep = null; audio.volume = 1; if (notify) emit('sleep'); }
export { cancelSleep };
/** seconds left on the sleep timer (null when off) */
export function sleepLeft() {
  const s = state.sleep;
  if (!s) return null;
  if (s.mode === 'min') return Math.max(0, (s.until - Date.now()) / 1000);
  return s.end != null ? Math.max(0, (s.end - absNow()) / (audio.playbackRate || 1)) : null;
}
function checkSleep() {
  const left = sleepLeft();
  if (left == null) return;
  // fade out over the last 10 s (iOS ignores audio.volume: there it simply stops)
  audio.volume = left < FADE_SEC ? Math.max(0, left / FADE_SEC) : 1;
  if (left <= 0.15) { audio.pause(); cancelSleep(); }
}
setInterval(() => { if (state.sleep && !audio.paused) { checkSleep(); emit('sleep'); } }, 1000);

// ---------- note preview: listen to the 10 s before a point, then stop there ----------
export async function preview(toAbs, seconds = 10) {
  state.preview = { stopAt: toAbs };
  await seekAbs(Math.max(0, toAbs - seconds));
  state.pausedAt = 0;
  try { await audio.play(); } catch {}
}
export function stopPreview() { if (state.preview) { state.preview = null; audio.pause(); } }

// ---------- forget ----------
export function unload() {
  audio.pause(); audio.removeAttribute('src'); audio.load();
  releaseUrls();
  cancelSleep(false);
  state.source = null; state.files = []; state.chapters = []; state.idx = -1; state.furthestAbs = null;
  emit('source');
}

// ---------- media session ----------
const blobToDataUrl = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(b); });
function updateMeta() {
  const s = state.source, f = state.files[state.idx];
  if (!('mediaSession' in navigator) || !s || !f) return;
  const ch = state.chapters[chapterIndex()];
  const art = state.artwork ? [{ src: state.artwork, sizes: '512x512', type: s.coverBlob?.type || 'image/jpeg' }]
    : [192, 512].map(n => ({ src: new URL(`icons/icon-${n}.png`, location.href).href, sizes: `${n}x${n}`, type: 'image/png' }));
  navigator.mediaSession.metadata = new MediaMetadata({ title: ch?.title || f.title || s.title, artist: s.author || 'Folio', album: s.title, artwork: art });
}
let lastChapter = -1;
function updatePositionState() {
  if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
  const { total, pos } = totals();
  // whole book when every file duration is known, otherwise the current file
  const d = total ?? audio.duration, p = total != null ? pos : audio.currentTime;
  if (!isFinite(d) || d <= 0) return;
  try { navigator.mediaSession.setPositionState({ duration: d, playbackRate: audio.playbackRate, position: Math.min(Math.max(0, p), d) }); } catch {}
}
if ('mediaSession' in navigator) {
  const set = (action, fn) => { try { navigator.mediaSession.setActionHandler(action, fn); } catch {} };
  set('play', () => play());
  set('pause', () => pause());
  set('seekbackward', d => seekBy(-(d?.seekOffset || 15)));
  set('seekforward', d => seekBy(d?.seekOffset || 30));
  set('previoustrack', () => prevChapter());
  set('nexttrack', () => nextChapter());
  set('seekto', d => { if (totals().total != null) seekAbs(d.seekTime); else audio.currentTime = d.seekTime; updatePositionState(); });
}

// ---------- element events ----------
audio.addEventListener('loadedmetadata', () => {
  if (state.pendingSeek != null) { audio.currentTime = state.pendingSeek; state.pendingSeek = null; }
  if (state.source) audio.playbackRate = state.source.rate ?? audio.playbackRate;
  // learn durations the import could not read
  const f = state.files[state.idx];
  if (f && !f.durationSec && isFinite(audio.duration)) { f.durationSec = audio.duration; filesDB.put(f); refreshChapterAbs(); }
  updatePositionState(); emit('time');
});
// the note preview stops at the captured point; timeupdate comes only every ~250 ms, so the last stretch is timed
let previewTimer = 0;
function checkPreview() {
  const p = state.preview;
  if (!p) return;
  const left = (p.stopAt - absNow()) / (audio.playbackRate || 1);
  clearTimeout(previewTimer);
  if (left <= 0.05) { state.preview = null; audio.pause(); }
  else if (left < 0.4) previewTimer = setTimeout(checkPreview, Math.max(0, left * 1000 - 20));
}
audio.addEventListener('timeupdate', () => {
  trackFurthest();
  checkPreview();
  if (state.sleep) checkSleep();
  const ci = chapterIndex();
  if (ci !== lastChapter) { lastChapter = ci; updateMeta(); emit('chapter'); }
  emit('time');
  if (!audio.paused && Date.now() - state.lastSaved > 5000) save('interval');
});
audio.addEventListener('seeking', () => { resetRun(); });
audio.addEventListener('seeked', () => { resetRun(); updatePositionState(); save('seek'); emit('time'); });
audio.addEventListener('ratechange', () => { resetRun(); updatePositionState(); emit('rate'); });
audio.addEventListener('play', () => { updatePositionState(); // a pause is not an interruption of the run (only seeks/rate changes are)
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing'; emit('state'); });
audio.addEventListener('pause', () => {
  state.pausedAt = Date.now();
  save('pause');
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
  emit('state');
});
audio.addEventListener('ended', () => {
  const n = state.idx + 1;
  if (n >= state.files.length) { save('end'); emit('state'); return; }
  const url = state.urls.get(n);
  if (url) {
    // synchronous switch inside the ended handler: required for locked-screen continuation on iOS.
    // Continuous listening across the file boundary is not an interruption (the run continues).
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
