// Full backup (phase 5): one JSON with the library's metadata, every note (incl. deleted flags) and settings;
// import merges it idempotently. No file bytes: a source whose file is not on this device is kept as a
// "missing file" record (removedAt + orphan) with its notes, and is linked to the file when the owner adds it.
import { sources, files as filesDB, annotations, settings, SCHEMA_VERSION } from './db.js';
import { VERSION } from './version.js';

export const FORMAT = 'folio-backup';
const COVER_MAX = 50 * 1024;          // covers up to 50 KB travel as data URLs; larger ones are left out
const LOCAL_ONLY_SETTINGS = ['persistAsked', 'persistResult', 'lastBackupAt', 'backupBannerUntil', 'noteDrafts'];
const REMINDER_DAYS = 7, REMINDER_NOTES = 10, SNOOZE_DAYS = 3, DAY = 86400000;

const fold = s => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
export const sameWork = (a, b) => a.kind === b.kind && fold(a.title) === fold(b.title) && fold(a.author) === fold(b.author);

const blobToDataUrl = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(b); });
const dataUrlToBlob = async u => (await fetch(u)).blob();

const SOURCE_FIELDS = ['id', 'kind', 'title', 'author', 'durationSec', 'chapters', 'progress', 'furthest', 'rate', 'reader',
  'addedAt', 'lastOpenedAt', 'obsidianPath', 'lastExportedAt', 'removedAt', 'orphan'];

export async function makeBackup(now = new Date()) {
  const [src, notes, st] = await Promise.all([sources.all({ removed: true }), annotations.all(), settings.all()]);
  const out = [];
  for (const s of src) {
    const o = Object.fromEntries(SOURCE_FIELDS.filter(k => s[k] !== undefined).map(k => [k, s[k]]));
    if (s.coverBlob && s.coverBlob.size <= COVER_MAX) o.cover = await blobToDataUrl(s.coverBlob);
    out.push(o);
  }
  for (const k of LOCAL_ONLY_SETTINGS) delete st[k];
  return { format: FORMAT, schemaVersion: SCHEMA_VERSION, appVersion: VERSION, exportedAt: now.toISOString(), sources: out, annotations: notes, settings: st };
}
export const backupName = (now = new Date()) => `folio-rezerve-${now.toISOString().slice(0, 10)}.json`;

/** make the backup and hand it to the share sheet (or download it); records lastBackupAt unless cancelled */
export async function runBackup() {
  const { shareOrDownload } = await import('./export.js');
  const now = new Date();
  const r = await shareOrDownload(backupName(now), JSON.stringify(await makeBackup(now), null, 1), 'application/json');
  if (r !== 'cancelled') await settings.set('lastBackupAt', now.toISOString());
  return r;
}

const newer = (a, b) => (a ?? '') > (b ?? '');

/**
 * Merge a backup into this device. Notes: by id, the newer updatedAt wins (a newer deletion wins too).
 * Sources: by id, else by (kind, title, author); otherwise a "missing file" record keeps the notes.
 * Importing the same backup again changes nothing. Returns counts and the titles still missing their file.
 */
export async function importBackup(data) {
  if (!data || data.format !== FORMAT || !Array.isArray(data.sources) || !Array.isArray(data.annotations)) throw new Error('Nav Folio rezerves kopijas fails');
  const r = { sourcesAdded: 0, sourcesMatched: 0, notesAdded: 0, notesUpdated: 0, settings: 0 };
  const local = await sources.all({ removed: true });
  const map = new Map(); // backup source id → local id
  for (const b of data.sources) {
    let cur = local.find(s => s.id === b.id) ?? local.find(s => !s.removedAt && sameWork(s, b)) ?? local.find(s => s.orphan && sameWork(s, b));
    if (cur) {
      map.set(b.id, cur.id);
      r.sourcesMatched++;
      // reading state: the newer progress wins, furthest only grows, per-book look is kept when set here
      await sources.update(cur.id, s => {
        if (b.progress && newer(b.progress.updatedAt, s.progress?.updatedAt)) s.progress = b.progress;
        const far = x => x?.absSec ?? x?.fraction ?? -1;
        if (b.furthest && far(b.furthest) > far(s.furthest)) s.furthest = b.furthest;
        for (const k of ['rate', 'reader', 'obsidianPath']) if (s[k] == null && b[k] != null) s[k] = b[k];
        if (newer(b.lastExportedAt, s.lastExportedAt)) s.lastExportedAt = b.lastExportedAt;
      });
      continue;
    }
    // not on this device: keep it (with its notes) as a record waiting for the file
    const rec = { ...Object.fromEntries(SOURCE_FIELDS.filter(k => b[k] !== undefined).map(k => [k, b[k]])),
      fileIds: [], coverBlob: b.cover ? await dataUrlToBlob(b.cover).catch(() => null) : null,
      removedAt: b.removedAt ?? new Date().toISOString(), orphan: !b.removedAt };
    await sources.put(rec);
    local.push(rec);
    map.set(b.id, rec.id);
    r.sourcesAdded++;
  }
  for (const a of data.annotations) {
    const sourceId = map.get(a.sourceId) ?? a.sourceId;
    const cur = await annotations.get(a.id);
    if (!cur) { await annotations.put({ ...a, sourceId }); r.notesAdded++; }
    else if (newer(a.updatedAt, cur.updatedAt)) { await annotations.put({ ...a, sourceId: cur.sourceId }); r.notesUpdated++; }
  }
  const have = await settings.all();
  for (const [k, v] of Object.entries(data.settings ?? {})) {
    if (LOCAL_ONLY_SETTINGS.includes(k)) continue;
    const stored = await settings.stored(k);
    if (stored === undefined && JSON.stringify(have[k]) !== JSON.stringify(v)) { await settings.set(k, v); r.settings++; }
  }
  r.missing = (await missingFiles()).map(s => s.title);
  return r;
}

/** sources whose file is not on this device (restored from a backup) */
export const missingFiles = async () => (await sources.all({ removed: true })).filter(s => s.orphan);

/**
 * A source was just added: if a record of the same work is waiting (restored from a backup, or deleted with
 * its notes kept), move its notes and reading state over and drop the record. Returns the number of notes moved.
 */
export async function adoptOrphans(src) {
  const waiting = (await sources.all({ removed: true })).filter(s => s.removedAt && s.id !== src.id && sameWork(s, src));
  let moved = 0;
  for (const w of waiting) {
    for (const n of await annotations.bySource(w.id, { deleted: true })) { await annotations.put({ ...n, sourceId: src.id }); if (!n.deleted) moved++; }
    await sources.update(src.id, s => {
      for (const k of ['progress', 'furthest', 'rate', 'reader', 'obsidianPath', 'lastExportedAt']) if (s[k] == null && w[k] != null) s[k] = w[k];
    });
    await sources.remove(w.id);
  }
  return moved;
}

// ---------- reminder ----------
/**
 * Banner when notes changed (added, edited, deleted) since the last full backup AND it is ≥ 7 days since that
 * backup (never backed up: since the first change) OR ≥ 10 notes changed. null = no banner.
 * Returns {days, count}.
 */
export function backupReminder({ lastBackupAt, bannerUntil, notes, now = Date.now() }) {
  if (bannerUntil && now < Date.parse(bannerUntil)) return null;
  const since = lastBackupAt ? Date.parse(lastBackupAt) : null;
  const changed = notes.filter(n => !since || Date.parse(n.updatedAt ?? n.createdAt) > since);
  if (!changed.length) return null;
  const from = since ?? Math.min(...changed.map(n => Date.parse(n.createdAt ?? n.updatedAt)));
  const days = Math.floor((now - from) / DAY);
  return days >= REMINDER_DAYS || changed.length >= REMINDER_NOTES ? { days, count: changed.length } : null;
}
export const daysWord = n => (n % 10 === 1 && n % 100 !== 11 ? 'dienu' : 'dienas');
export const snoozeUntil = (now = Date.now()) => new Date(now + SNOOZE_DAYS * DAY).toISOString();
