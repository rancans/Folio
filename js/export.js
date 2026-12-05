// Export of one source's notes (phase 5): Obsidian Markdown, JSON, obsidian:// URL, share / download.
// The functions that build text are pure (tested with golden files); share/download touch the browser.
import { fmtTime } from './ui.js';
import { compare as compareCFI } from '../vendor/foliate-js/epubcfi.js';

export const FOLDERS = { ebook: '50_Lasisana/Gramatas/', audiobook: '50_Lasisana/Audiogramatas/', youtube: '50_Lasisana/Video/', pdf: '50_Lasisana/PDF/' };
export const OBSIDIAN_URL_WARN = 60 * 1024;

/** characters that are illegal in file names or break Obsidian links */
const ILLEGAL = /[\\/:*?"<>|#^[\]]/g;
export function sanitizeName(s) {
  return String(s ?? '').replace(ILLEGAL, ' ').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').replace(/[. ]+$/, '');
}
/** "Autors – Nosaukums.md" (just "Nosaukums.md" without an author) */
export function fileName(src) {
  const t = sanitizeName(src.title) || 'Bez nosaukuma', a = sanitizeName(src.author);
  return `${(a ? `${a} – ${t}` : t).slice(0, 150)}.md`;
}
export const obsidianPath = src => (FOLDERS[src.kind] ?? '50_Lasisana/') + fileName(src);

const pad = n => String(n).padStart(2, '0');
/** local time without seconds: 2026-12-05T21:14 */
export const localStamp = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

// ---------- places ----------
function audioPlaces(src, files) {
  const start = i => files.slice(0, i).reduce((n, f) => n + (f.durationSec ?? 0), 0);
  const abs = n => start(n.pos?.file ?? 0) + (n.pos?.t ?? 0);
  const chapters = (src.chapters ?? []).map(c => ({ title: c.title, abs: c.abs ?? (c.file != null ? start(c.file) + (c.t ?? 0) : c.start ?? 0) })).sort((a, b) => a.abs - b.abs);
  const chapterOf = x => { let i = -1; chapters.forEach((c, k) => { if (c.abs <= x + 0.001) i = k; }); return i < 0 ? null : chapters[i]; };
  return { abs, chapterOf, total: files.reduce((n, f) => n + (f.durationSec ?? 0), 0) };
}
const byCFI = (a, b) => { try { return compareCFI(a.pos, b.pos); } catch { return 0; } };

/** reading progress 0..1 and "izlasīta"/"lasu" (≥ 98 % of the furthest point or the current place) */
export function progressOf(src, files = []) {
  let cur = src.progress?.fraction ?? 0, far = src.furthest?.fraction ?? 0;
  if (src.kind === 'audiobook' && src.furthest?.absSec != null) {
    const total = files.reduce((n, f) => n + (f.durationSec ?? 0), 0) || src.durationSec;
    if (total) far = src.furthest.absSec / total;
  }
  return { fraction: cur, done: Math.max(cur, far) >= 0.98 };
}

// ---------- links ----------
/** app base URL (works wherever the app is hosted) */
export const appBase = () => location.origin + location.pathname;
const enc = s => encodeURIComponent(s).replace(/[()!*']/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
/**
 * The app link to a note's place. &l= (readable place, e.g. 01:23:45 or lpp. 12) and &s= (title) only serve a
 * device without this book: its error screen says what the link pointed to; the app ignores them otherwise.
 */
export function deepLink(src, n, base, label = '') {
  const extra = `${label ? `&l=${enc(label)}` : ''}&s=${enc(src.title ?? '')}`;
  if (src.kind === 'audiobook') return `${base}#/audio/${enc(src.id)}?at=${n.pos.file}:${(+n.pos.t).toFixed(2)}${extra}`;
  if (src.kind === 'pdf') return `${base}#/book/${enc(src.id)}?page=${n.pos?.page ?? n.page ?? 1}${extra}`;
  return `${base}#/book/${enc(src.id)}?at=${enc(n.pos)}${extra}`;
}

// ---------- not yet exported (0.7.0) ----------
/**
 * How many of a source's notes changed since its last export: live notes updated after lastExportedAt, plus notes
 * deleted after it that had been exported. Without lastExportedAt: every live note.
 */
export function unexported(src, notes) {
  const at = src.lastExportedAt;
  if (!at) return notes.filter(n => !n.deleted).length;
  return notes.filter(n => (n.updatedAt ?? n.createdAt ?? '') > at && (!n.deleted || (n.createdAt ?? '') <= at)).length;
}

// ---------- block ids: ^f-xxxx (first hex of the id after its 'a-' prefix), unique within the file ----------
function fnv(s) { let h = 0x811c9dc5; for (const c of s) { h ^= c.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16).padStart(8, '0'); }
function blockIds(notes) {
  const used = new Set(), out = new Map();
  for (const n of notes) {
    const hex = (String(n.id).toLowerCase().replace(/^[a-z]+-/, '').replace(/[^0-9a-f]/g, '') + fnv(String(n.id)) + fnv(n.id + '#')).slice(0, 24);
    let len = 4, id;
    do { id = 'f-' + hex.slice(0, len++); } while (used.has(id) && len <= hex.length);
    if (used.has(id)) id = 'f-' + hex + '-' + used.size; // practically unreachable
    used.add(id); out.set(n.id, id);
  }
  return out;
}

// a comment line that would turn into a heading gets its # escaped (everything else is the owner's text)
const safeLine = l => /^#{1,6}(\s|$)/.test(l) ? '\\' + l : l;
const tagLine = tags => (tags ?? []).map(t => '#' + String(t).replace(/\s+/g, '-')).join(' ');

/** notes in place order, grouped by chapter: [{title, notes: [{n, label}]}] */
export function grouped(src, notes, files = []) {
  const live = notes.filter(n => !n.deleted);
  const groups = [];
  const push = (title, item) => { if (!groups.length || groups.at(-1).title !== title) groups.push({ title, items: [] }); groups.at(-1).items.push(item); };
  if (src.kind === 'audiobook') {
    const P = audioPlaces(src, files);
    for (const n of [...live].sort((a, b) => P.abs(a) - P.abs(b))) {
      const ch = P.chapterOf(P.abs(n));
      push(ch?.title || n.chapter || files[n.pos?.file]?.title || src.title, { n, label: fmtTime(P.abs(n)) });
    }
  } else if (src.kind === 'pdf') {
    const order = (a, b) => ((a.pos?.page ?? 0) - (b.pos?.page ?? 0)) || ((a.pos?.rects?.[0]?.[1] ?? -1) - (b.pos?.rects?.[0]?.[1] ?? -1));
    for (const n of [...live].sort(order)) push(n.chapter || 'Piezīmes', { n, label: `lpp. ${n.pos?.page ?? n.page}` });
  } else {
    for (const n of [...live].sort(byCFI)) {
      const label = n.page ? `lpp. ${n.page}` : [n.chapter, n.fraction != null ? `${Math.round(n.fraction * 100)}%` : null].filter(Boolean).join(' · ') || 'Vieta grāmatā';
      push(n.chapter || 'Bez nodaļas', { n, label });
    }
  }
  return groups;
}

const yamlStr = s => JSON.stringify(String(s ?? ''));

/** Obsidian Markdown for one source */
export function toMarkdown({ src, notes, files = [], base, now = new Date() }) {
  const { fraction, done } = progressOf(src, files);
  const groups = grouped(src, notes, files);
  const ids = blockIds(groups.flatMap(g => g.items.map(i => i.n)));
  const out = [
    '---',
    'type: avots',
    `kind: ${src.kind}`,
    `title: ${yamlStr(src.title)}`,
    `author: ${yamlStr(src.author)}`,
    `folio_id: ${src.id}`,
    `status: ${done ? 'izlasīta' : 'lasu'}`,
    `progress: ${Math.round(fraction * 100)}%`,
    `exported: ${localStamp(now)}`,
    'tags: [folio, lasisana]',
    '---',
    `# ${src.title}`,
    '> Ģenerē Folio. Šeit nelabo, savas domas raksti [[Atziņas]] vai citā piezīmē.',
  ];
  for (const g of groups) {
    out.push('', `## ${g.title}`);
    for (const { n, label } of g.items) {
      const bid = `^${ids.get(n.id)}`, tags = tagLine(n.tags);
      const comment = String(n.comment ?? '').trim().split(/\r?\n/).map(safeLine);
      const hasComment = comment.join('').trim() !== '';
      out.push('', `### [${label}](${deepLink(src, n, base, label)})`);
      if (src.kind === 'audiobook') {
        if (hasComment) { comment[0] = `Komentārs: ${comment[0]}`; out.push(...comment); }
        out.push([tags, bid].filter(Boolean).join(' '));
      } else {
        const quote = String(n.quote ?? '').trim();
        if (quote) out.push(...quote.split(/\r?\n/).map(l => `> ${l}`.trimEnd()));
        if (hasComment) out.push('', ...comment, [tags, bid].filter(Boolean).join(' '));
        else if (tags) out.push('', `${tags} ${bid}`);
        else out.push('', bid); // Obsidian: an id for a quote goes on its own line after a blank line
      }
    }
  }
  return out.join('\n') + '\n';
}

/** machine-readable export of one source (plan structure) */
export function toJSON({ src, notes, files = [], now = new Date() }) {
  const { fraction, done } = progressOf(src, files);
  return {
    book_title: src.title,
    media_type: src.kind,
    exported_at: now.toISOString(),
    source: { id: src.id, kind: src.kind, title: src.title, author: src.author, progress: Math.round(fraction * 1000) / 1000, status: done ? 'izlasīta' : 'lasu',
      obsidian_path: obsidianPath(src), duration_sec: src.durationSec ?? null },
    annotations: grouped(src, notes, files).flatMap(g => g.items.map(({ n, label }) => ({
      id: n.id, type: n.type, pos: n.pos, location_label: label, chapter: g.title || null, quote: n.quote || null,
      comment: n.comment || '', tags: n.tags ?? [], created_at: n.createdAt, updated_at: n.updatedAt,
    }))),
  };
}

/** obsidian://new … creates/overwrites the note in the vault */
export function obsidianUrl({ vault = 'Max', path, md }) {
  return `obsidian://new?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(path.replace(/\.md$/, ''))}&content=${encodeURIComponent(md)}&overwrite=true`;
}

/**
 * Share a file (iOS share sheet → "Save to Files" → OneDrive/…) or, where files cannot be shared, download it.
 * Resolves 'shared' | 'downloaded' | 'cancelled'.
 */
export async function shareOrDownload(name, text, type) {
  const file = new File([text], name, { type });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return 'shared'; }
    catch (e) { if (e?.name === 'AbortError') return 'cancelled'; console.warn('share failed, downloading', e); }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.style.display = 'none';
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return 'downloaded';
}
