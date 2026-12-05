// Note drafts (0.7.0): what is typed in a note sheet is kept until it is saved or discarded, so a reload, an iOS
// kill or a stray tap does not lose it. Stored in settings `noteDrafts` = {[key]: draft} (this device only, not in
// backups). Draft keys: new audio note = sourceId (one per book); new book note = sourceId|posKey; edit = note id.
// draft = {key, sourceId, sourceKind, sourceTitle, kind: 'new'|'edit', what: 'audio'|'selection'|'page'|'edit',
//          origin: 'player'|'reader'|'notes', noteId?, pos, quote, chapter, page, fraction, abs?, absAtOpen?,
//          comment, tags, createdAt, updatedAt}
import { settings } from './db.js';
import { fmtTime } from './ui.js';

const KEY = 'noteDrafts';
const DELAY = 250; // ≤ 300 ms after the last keystroke
const pending = new Map(); // key → {draft|null, timer}
let chain = Promise.resolve();

function write(key, draft) {
  chain = chain.then(async () => {
    const map = { ...((await settings.get(KEY)) ?? {}) };
    if (draft) map[key] = draft;
    else if (key in map) delete map[key];
    else return;
    await settings.set(KEY, map);
  }).catch(e => console.warn('note draft', e));
  return chain;
}

/** keep `draft` (debounced) */
export function put(draft) {
  const p = pending.get(draft.key);
  if (p) clearTimeout(p.timer);
  const d = { ...draft, tags: [...(draft.tags ?? [])], updatedAt: new Date().toISOString() };
  pending.set(draft.key, { draft: d, timer: setTimeout(() => { pending.delete(draft.key); write(draft.key, d); }, DELAY) });
}
/** forget a draft (saved or discarded) */
export function remove(key) {
  const p = pending.get(key);
  if (p) { clearTimeout(p.timer); pending.delete(key); }
  return write(key, null);
}
/** write what is waiting now (the app goes to the background or is closed) */
export function flush() {
  for (const [key, p] of pending) { clearTimeout(p.timer); write(key, p.draft); }
  pending.clear();
  return chain;
}
export async function all() {
  await flush();
  return Object.values((await settings.get(KEY)) ?? {}).sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
}
export const get = async key => (await all()).find(d => d.key === key) ?? null;
export const forSource = async id => (await all()).filter(d => d.sourceId === id);

addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
addEventListener('pagehide', () => flush());

// ---------- where a draft belongs ----------
/** readable place: audio time, "lpp. N", the chapter or "vieta grāmatā" */
export function placeLabel(d) {
  if (d.sourceKind === 'audiobook') return d.abs != null ? fmtTime(d.abs) : 'audiogrāmatā';
  const page = d.pos?.page ?? d.page;
  if (page) return `lpp. ${page}`;
  return d.chapter || 'vieta grāmatā';
}
/** the route that reopens the sheet: the player/reader at the place, or the notes screen for edits made there */
export function hrefFor(d) {
  const id = encodeURIComponent(d.sourceId), k = `draft=${encodeURIComponent(d.key)}`;
  if (d.origin === 'notes' || (d.kind === 'edit' && d.sourceKind === 'audiobook')) return `#/notes/${id}?${k}`;
  if (d.sourceKind === 'audiobook') {
    const p = d.atPos ?? d.pos ?? { file: 0, t: 0 };
    return `#/audio/${id}?at=${p.file}:${(+p.t).toFixed(2)}&${k}`;
  }
  if (d.sourceKind === 'pdf') return `#/book/${id}?page=${d.pos?.page ?? d.page ?? 1}&${k}`;
  return `#/book/${id}?${typeof d.pos === 'string' ? `at=${encodeURIComponent(d.pos)}&` : ''}${k}`;
}
export const sameTags = (a, b) => { const x = new Set(a), y = new Set(b); return x.size === y.size && [...x].every(t => y.has(t)); };
