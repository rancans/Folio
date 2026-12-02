// Adding files to the library: EPUB → one source each; all audio files picked together → one audiobook
// (sorted by name). Metadata is read cheaply: EPUB via foliate's parser, audio via ID3v2 / MP4 tags.
// Bytes are copied into store.js (OPFS or IndexedDB) in 4 MB slices with progress.
import { makeBook } from '../vendor/foliate-js/view.js';
import * as store from './store.js';
import { sources, files as filesDB, annotations, newId, settings, tx } from './db.js';

const ext = name => (name.split('.').pop() || '').toLowerCase();
export const AUDIO_EXT = ['mp3', 'm4a', 'm4b', 'aac', 'mp4', 'wav', 'ogg', 'opus', 'flac'];
export const kindOfFile = f => ext(f.name) === 'epub' || f.type === 'application/epub+zip' ? 'ebook'
  : AUDIO_EXT.includes(ext(f.name)) || f.type.startsWith('audio/') ? 'audio' : null;
export function mimeFor(name, fallback = '') {
  const e = ext(name);
  if (e === 'epub') return 'application/epub+zip';
  if (e === 'mp3') return 'audio/mpeg';
  if (['m4a', 'm4b', 'aac', 'mp4'].includes(e)) return 'audio/mp4';
  if (e === 'wav') return 'audio/wav';
  if (e === 'ogg' || e === 'opus') return 'audio/ogg';
  if (e === 'flac') return 'audio/flac';
  return fallback || 'application/octet-stream';
}
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
const stripExt = n => n.replace(/\.[^.]+$/, '');

// ---------- EPUB ----------
const langMap = x => !x ? '' : typeof x === 'string' ? x : x.name ? langMap(x.name) : Object.values(x)[0] ?? '';
const contributors = x => !x ? '' : [].concat(x).map(langMap).filter(Boolean).join(', ');
function flatToc(items, out = [], depth = 0) {
  for (const it of items ?? []) { if (out.length > 2000) break; out.push({ title: langMap(it.label).trim(), href: it.href, depth }); flatToc(it.subitems, out, depth + 1); }
  return out;
}
export async function readEpubMeta(file) {
  const book = await makeBook(file);
  const m = book.metadata ?? {};
  let cover = null;
  try { cover = await book.getCover?.(); } catch {}
  const out = { title: langMap(m.title).trim(), author: contributors(m.author).trim(), coverBlob: cover ? await shrinkCover(cover) : null, chapters: flatToc(book.toc) };
  try { book.destroy?.(); } catch {}
  return out;
}

/** Downscale covers to ≤ 480 px wide JPEG (keeps the DB small); returns the original if that fails (e.g. SVG). */
export async function shrinkCover(blob, max = 480) {
  try {
    const bmp = await createImageBitmap(blob);
    if (bmp.width <= max && blob.size < 200_000) { bmp.close?.(); return blob; }
    const scale = Math.min(1, max / bmp.width);
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close?.();
    return await new Promise(r => c.toBlob(b => r(b || blob), 'image/jpeg', 0.85));
  } catch { return blob.type.startsWith('image/') ? blob : null; }
}

// ---------- audio tags ----------
const readBytes = async (blob, start, len) => new Uint8Array(await blob.slice(start, start + len).arrayBuffer());
const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const synchsafe = (b, o) => (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3];
const latin1 = b => String.fromCharCode(...b);

function decodeText(b) {
  if (!b.length) return '';
  const enc = b[0], body = b.subarray(1);
  let s;
  if (enc === 0) s = latin1(body);
  else if (enc === 3) s = new TextDecoder('utf-8').decode(body);
  else if (enc === 1) s = new TextDecoder(body[0] === 0xFE ? 'utf-16be' : 'utf-16le').decode(body.subarray(body[0] === 0xFE || body[0] === 0xFF ? 2 : 0));
  else s = new TextDecoder('utf-16be').decode(body);
  return s.replace(/\0+$/, '').split('\0')[0].trim();
}
function apicImage(b, v22) {
  const enc = b[0];
  let o = 1, mime;
  if (v22) { mime = 'image/' + latin1(b.subarray(1, 4)).toLowerCase().replace('jpg', 'jpeg'); o = 4; }
  else { const end = b.indexOf(0, 1); mime = latin1(b.subarray(1, end)) || 'image/jpeg'; o = end + 1; }
  o += 1; // picture type
  // description, terminated by 0 (or 00 00 for UTF-16)
  if (enc === 1 || enc === 2) { while (o + 1 < b.length && !(b[o] === 0 && b[o + 1] === 0)) o += 2; o += 2; }
  else { while (o < b.length && b[o] !== 0) o++; o += 1; }
  if (!mime.includes('/')) mime = 'image/jpeg';
  return new Blob([b.subarray(o)], { type: mime });
}

/** ID3v2.2–2.4: {title, album, artist, albumArtist, cover} – reads at most the tag (capped at 8 MB). */
export async function readId3(file) {
  const h = await readBytes(file, 0, 10);
  if (latin1(h.subarray(0, 3)) !== 'ID3') return null;
  const ver = h[3], size = synchsafe(h, 6);
  const b = await readBytes(file, 10, Math.min(size, 8 * 1024 * 1024));
  const out = {};
  let o = 0;
  if (h[5] & 0x40 && ver >= 3) o += ver === 4 ? synchsafe(b, 0) : u32(b, 0) + 4; // extended header
  const v22 = ver === 2, idLen = v22 ? 3 : 4, hdr = v22 ? 6 : 10;
  const map = v22 ? { TT2: 'title', TAL: 'album', TP1: 'artist', TP2: 'albumArtist' } : { TIT2: 'title', TALB: 'album', TPE1: 'artist', TPE2: 'albumArtist' };
  while (o + hdr <= b.length) {
    const id = latin1(b.subarray(o, o + idLen));
    if (!/^[A-Z0-9]+$/.test(id)) break; // padding
    const fsize = v22 ? (b[o + 3] << 16) | (b[o + 4] << 8) | b[o + 5] : ver === 4 ? synchsafe(b, o + 4) : u32(b, o + 4);
    const data = b.subarray(o + hdr, o + hdr + fsize);
    if (map[id]) out[map[id]] = decodeText(data);
    else if ((id === 'APIC' || id === 'PIC') && !out.cover) { try { out.cover = apicImage(data, v22); } catch {} }
    o += hdr + fsize;
  }
  return out;
}

/** MP4/M4B: {title, album, artist, albumArtist, cover, durationSec} from moov (≤ 32 MB, may sit at the end). */
export async function readMp4(file) {
  let o = 0, moov = null;
  for (let n = 0; o + 8 <= file.size && n < 64; n++) {
    const h = await readBytes(file, o, 16);
    let size = u32(h, 0);
    const type = latin1(h.subarray(4, 8));
    if (n === 0 && type !== 'ftyp') return null;
    if (size === 1) size = u32(h, 8) * 2 ** 32 + u32(h, 12);
    else if (size === 0) size = file.size - o;
    if (size < 8) return null;
    if (type === 'moov') { if (size > 32 * 1024 * 1024) return null; moov = await readBytes(file, o, size); break; }
    o += size;
  }
  if (!moov) return null;
  const children = (b, start, end) => {
    const out = [];
    for (let p = start; p + 8 <= end;) {
      const size = u32(b, p), type = latin1(b.subarray(p + 4, p + 8));
      if (size < 8 || p + size > end) break;
      out.push({ type, start: p + 8, end: p + size });
      p += size;
    }
    return out;
  };
  const find = (list, t) => list.find(x => x.type === t);
  const top = children(moov, 8, moov.length);
  const out = {};
  const mvhd = find(top, 'mvhd');
  if (mvhd) {
    const v = moov[mvhd.start], p = mvhd.start + 4;
    const scale = v === 1 ? u32(moov, p + 16) : u32(moov, p + 8);
    const dur = v === 1 ? u32(moov, p + 20) * 2 ** 32 + u32(moov, p + 24) : u32(moov, p + 12);
    if (scale) out.durationSec = dur / scale;
  }
  const udta = find(top, 'udta');
  const meta = udta && find(children(moov, udta.start, udta.end), 'meta');
  const ilst = meta && find(children(moov, meta.start + 4, meta.end), 'ilst');
  if (ilst) {
    const keys = { '\xA9nam': 'title', '\xA9alb': 'album', '\xA9ART': 'artist', aART: 'albumArtist', covr: 'cover' };
    for (const item of children(moov, ilst.start, ilst.end)) {
      const key = keys[item.type];
      const data = key && find(children(moov, item.start, item.end), 'data');
      if (!data) continue;
      const kind = u32(moov, data.start) & 0xFFFFFF, payload = moov.subarray(data.start + 8, data.end);
      if (key === 'cover') out.cover = new Blob([payload], { type: kind === 14 ? 'image/png' : 'image/jpeg' });
      else out[key] = new TextDecoder().decode(payload).trim();
    }
  }
  return out;
}

export async function readAudioTags(file) {
  try {
    const e = ext(file.name);
    if (['m4a', 'm4b', 'mp4', 'aac'].includes(e)) return (await readMp4(file)) ?? {};
    return (await readId3(file)) ?? {};
  } catch (err) { console.warn('tags', file.name, err); return {}; }
}

/** Duration via a media element (metadata only); null if the browser will not tell within `ms`. */
export function probeDuration(blob, mime, ms = 4000) {
  return new Promise(resolve => {
    const a = document.createElement('audio');
    const url = URL.createObjectURL(mime ? new Blob([blob], { type: mime }) : blob);
    const done = v => { clearTimeout(t); a.removeAttribute('src'); a.load(); URL.revokeObjectURL(url); resolve(v); };
    const t = setTimeout(() => done(null), ms);
    a.preload = 'metadata';
    a.onloadedmetadata = () => done(isFinite(a.duration) ? a.duration : null);
    a.onerror = () => done(null);
    a.src = url;
  });
}

function commonTitle(names) {
  const bases = names.map(stripExt);
  if (bases.length === 1) return bases[0];
  let p = bases[0];
  for (const n of bases) while (p && !n.startsWith(p)) p = p.slice(0, -1);
  p = p.replace(/[\s\-_.,:;(#]*(\d+|cd|disc|part|daļa|nodaļa)?[\s\-_.,:;(#]*$/i, '').trim();
  return p.length >= 3 ? p : bases[0];
}

// ---------- import ----------
/**
 * Import picked files. onProgress({ step, steps, name, written, total, fraction }).
 * Returns the created sources. Unsupported files are reported in `skipped`.
 */
export async function importFiles(fileList, onProgress = () => {}) {
  const all = [...fileList];
  const epubs = all.filter(f => kindOfFile(f) === 'ebook');
  const audio = all.filter(f => kindOfFile(f) === 'audio').sort(byName);
  const skipped = all.filter(f => !kindOfFile(f)).map(f => f.name);
  const totalBytes = [...epubs, ...audio].reduce((n, f) => n + f.size, 0) || 1;
  const steps = epubs.length + audio.length;
  let doneBytes = 0, step = 0;
  const created = [];

  if (steps && !(await settings.get('persistAsked'))) {
    // ask once, on the first add (iOS answers without a prompt)
    settings.set('persistAsked', true);
    store.persist().then(r => settings.set('persistResult', r)).catch(() => {});
  }

  const copy = async (f, sourceId, order, extra = {}) => {
    step++;
    const id = newId('f-');
    const report = (w, t) => onProgress({ step, steps, name: f.name, written: w, total: t, fraction: (doneBytes + w) / totalBytes });
    const slow = globalThis.folioTest?.slowImportMs;
    if (slow) await new Promise(r => setTimeout(r, slow)); // tests: make the progress UI observable
    const { backend } = await store.put(id, f, report);
    doneBytes += f.size;
    const rec = { id, sourceId, order, name: f.name, mime: mimeFor(f.name, f.type), size: f.size, backend, ...extra };
    await filesDB.put(rec);
    return rec;
  };

  for (const f of epubs) {
    let meta = {};
    try { meta = await readEpubMeta(f); } catch (e) { console.warn('epub meta', f.name, e); }
    const sourceId = newId('s-');
    const rec = await copy(f, sourceId, 0);
    created.push(await sources.add({ id: sourceId, kind: 'ebook', title: meta.title || stripExt(f.name), author: meta.author,
      coverBlob: meta.coverBlob, fileIds: [rec.id], chapters: meta.chapters ?? [] }));
  }

  if (audio.length) {
    const sourceId = newId('s-');
    const tags = await Promise.all(audio.map(readAudioTags));
    const first = tags.find(t => t.album || t.title) ?? {};
    const title = (audio.length > 1 ? first.album : first.album || first.title) || commonTitle(audio.map(f => f.name));
    const author = tags.map(t => t.albumArtist || t.artist).find(Boolean) ?? '';
    const coverRaw = tags.map(t => t.cover).find(Boolean);
    const recs = [];
    for (const [i, f] of audio.entries()) {
      const durationSec = tags[i].durationSec ?? await probeDuration(f, mimeFor(f.name, f.type));
      recs.push(await copy(f, sourceId, i, { durationSec, title: tags[i].title || stripExt(f.name) }));
    }
    let t = 0;
    const chapters = recs.map((r, i) => { const c = { title: r.title, file: i, start: t }; t += r.durationSec ?? 0; return c; });
    const known = recs.every(r => r.durationSec);
    created.push(await sources.add({ id: sourceId, kind: 'audiobook', title, author, coverBlob: coverRaw ? await shrinkCover(coverRaw) : null,
      fileIds: recs.map(r => r.id), durationSec: known ? t : null, chapters }));
  }
  return { created, skipped };
}

/** Delete a source's files; keepNotes → leave a tombstone so kept notes still know their book. */
export async function deleteSource(id, { keepNotes = true } = {}) {
  const src = await sources.get(id);
  if (!src) return;
  for (const f of await filesDB.bySource(id)) {
    try { await store.remove(f.id, f.backend); } catch (e) { console.warn('remove bytes', e); }
    await filesDB.del(f.id);
  }
  const notes = await annotations.bySource(id, { deleted: true });
  if (keepNotes && notes.some(n => !n.deleted)) {
    await sources.update(id, s => { s.removedAt = new Date().toISOString(); s.fileIds = []; s.coverBlob = null; });
  } else {
    for (const n of notes) await annotations.purge(n.id);
    await tx('sources', 'readwrite', s => s.sources.delete(id));
  }
}
