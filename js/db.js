// Folio data layer (phase 1). One IndexedDB database "folio-app" (the phase-0 lab keeps its own "folio" DB).
//
// stores (schemaVersion 1):
//   sources      {id, kind: 'ebook'|'pdf'|'audiobook'|'youtube', title, author, coverBlob?, fileIds[], durationSec?,
//                 chapters[], progress: {pos, fraction, label?, updatedAt}|null, furthest: {pos, fraction, updatedAt}|null,
//                 addedAt, lastOpenedAt, obsidianPath?, removedAt?}
//                 pos is kind specific: ebook → CFI string; pdf → {page} (1-based); audiobook → {file: index, t: seconds}
//                 audiobook furthest = {pos: {file, t}, absSec, updatedAt} (continuous-listening rule, furthest.js);
//                 rate?: playback speed for this book
//                 reader?: ebook look {font: %, lh: 0..2, margin: 0..2, hideScans} (theme is the global setting); pdf {zoom: 'fit-page'|'fit-width'}
//                 chapters (audiobook): [{title, file, t, abs}] (0.1.0 records: {title, file, start})
//                 removedAt: the source was deleted but its notes were kept (tombstone, hidden in the library)
//                 orphan: restored from a backup without its file ("Trūkst fails"); relinked when the file is added
//                 lastExportedAt: last Obsidian/JSON export of its notes
//   files        {id, sourceId, order, name, mime, size, durationSec?, backend: 'opfs-writable'|'opfs-worker'|'idb'}
//                 the bytes live in store.js (OPFS file named by id, or the `blobs` store below)
//   annotations  {id, sourceId, type: 'note'|'highlight'|'bookmark', pos (as source pos; pdf highlights {page, rects: [[x, y, w, h] page fractions]}), quote?, comment, tags[], chapter?, page?, fraction?,
//                 createdAt, updatedAt, deleted?}
//   settings     {key, value}
//   blobs        IndexedDB fallback for file bytes (out-of-line key = file id)
// Times are ISO strings.
export const DB_NAME = 'folio-app';
export const SCHEMA_VERSION = 1;

let dbp = null;
export function openDB() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, SCHEMA_VERSION);
    req.onupgradeneeded = e => {
      const db = req.result;
      if (e.oldVersion < 1) {
        const s = db.createObjectStore('sources', { keyPath: 'id' });
        s.createIndex('kind', 'kind');
        s.createIndex('lastOpenedAt', 'lastOpenedAt');
        const f = db.createObjectStore('files', { keyPath: 'id' });
        f.createIndex('sourceId', 'sourceId');
        const a = db.createObjectStore('annotations', { keyPath: 'id' });
        a.createIndex('sourceId', 'sourceId');
        db.createObjectStore('settings', { keyPath: 'key' });
        db.createObjectStore('blobs');
      }
      // future migrations: if (e.oldVersion < 2) { … }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbp = null; }; // a newer app version in another tab upgrades
      resolve(db);
    };
    req.onerror = () => { dbp = null; reject(req.error); };
    req.onblocked = () => console.warn('folio-app DB upgrade blocked by another tab');
  });
  return dbp;
}

const wrap = req => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });

/** Run fn(stores) in one transaction over `names`; resolves with fn's (awaited) value after commit. */
export async function tx(names, mode, fn) {
  const db = await openDB();
  const t = db.transaction(names, mode);
  const stores = Object.fromEntries([].concat(names).map(n => [n, t.objectStore(n)]));
  const done = new Promise((resolve, reject) => { t.oncomplete = resolve; t.onerror = () => reject(t.error); t.onabort = () => reject(t.error || new Error('aborted')); });
  let value = fn(stores);
  if (value instanceof IDBRequest) value = wrap(value);
  value = await value;
  await done;
  return value;
}

const now = () => new Date().toISOString();
export const newId = (prefix = '') => prefix + (crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);

// ---------- sources ----------
export const KINDS = ['ebook', 'pdf', 'audiobook', 'youtube'];

export const sources = {
  get: id => tx('sources', 'readonly', s => s.sources.get(id)),
  /** all sources, without tombstones unless {removed: true} */
  async all({ removed = false } = {}) {
    const all = await tx('sources', 'readonly', s => s.sources.getAll());
    return removed ? all : all.filter(x => !x.removedAt);
  },
  async add(data) {
    if (!KINDS.includes(data.kind)) throw new Error('bad kind ' + data.kind);
    const src = {
      id: data.id ?? newId('s-'), kind: data.kind, title: data.title || 'Bez nosaukuma', author: data.author || '',
      coverBlob: data.coverBlob ?? null, fileIds: data.fileIds ?? [], durationSec: data.durationSec ?? null,
      chapters: data.chapters ?? [], progress: null, furthest: null,
      addedAt: data.addedAt ?? now(), lastOpenedAt: data.lastOpenedAt ?? null, obsidianPath: data.obsidianPath ?? null,
    };
    await tx('sources', 'readwrite', s => s.sources.add(src));
    return src;
  },
  put: src => tx('sources', 'readwrite', s => s.sources.put(src)),
  remove: id => tx('sources', 'readwrite', s => s.sources.delete(id)),
  /** read-modify-write in one transaction; fn may mutate and/or return the new record */
  update: (id, fn) => tx('sources', 'readwrite', async s => {
    const cur = await wrap(s.sources.get(id));
    if (!cur) return null;
    const next = fn(cur) ?? cur;
    s.sources.put(next);
    return next;
  }),
  touch: id => sources.update(id, s => { s.lastOpenedAt = now(); }),
  /** progress = {pos, fraction, label?}; furthest follows the largest fraction seen */
  setProgress: (id, p) => sources.update(id, s => {
    const at = now();
    s.progress = { ...p, updatedAt: at };
    // audiobooks: furthest follows the continuous-listening rule in furthest.js (written by the audio engine)
    if (s.kind !== 'audiobook' && p.fraction != null && (!s.furthest || p.fraction > (s.furthest.fraction ?? -1))) s.furthest = { pos: p.pos, fraction: p.fraction, updatedAt: at };
  }),
  /** last opened source that is not removed */
  async lastOpened() {
    const all = (await sources.all()).filter(s => s.lastOpenedAt);
    all.sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt));
    return all[0] ?? null;
  },
};

// ---------- files ----------
export const files = {
  get: id => tx('files', 'readonly', s => s.files.get(id)),
  put: f => tx('files', 'readwrite', s => s.files.put(f)),
  async bySource(sourceId) {
    const list = await tx('files', 'readonly', s => s.files.index('sourceId').getAll(sourceId));
    return list.sort((a, b) => a.order - b.order);
  },
  del: id => tx('files', 'readwrite', s => s.files.delete(id)),
  all: () => tx('files', 'readonly', s => s.files.getAll()),
};

// ---------- annotations ----------
export const annotations = {
  get: id => tx('annotations', 'readonly', s => s.annotations.get(id)),
  async add(data) {
    const t = now();
    const a = { id: data.id ?? newId('a-'), sourceId: data.sourceId, type: data.type ?? 'note', pos: data.pos,
      quote: data.quote ?? '', comment: data.comment ?? '', tags: data.tags ?? [], chapter: data.chapter ?? '',
      ...(data.page != null ? { page: String(data.page) } : {}),
      ...(data.fraction != null ? { fraction: data.fraction } : {}),   // ebook: place in the book (0..1) for export labels
      createdAt: data.createdAt ?? t, updatedAt: t };
    await tx('annotations', 'readwrite', s => s.annotations.add(a));
    return a;
  },
  update: (id, patch) => tx('annotations', 'readwrite', async s => {
    const cur = await wrap(s.annotations.get(id));
    if (!cur) return null;
    const next = { ...cur, ...patch, updatedAt: now() };
    s.annotations.put(next);
    return next;
  }),
  /** store a whole record as is (backup import, relinking) */
  put: a => tx('annotations', 'readwrite', s => s.annotations.put(a)),
  /** soft delete (kept for sync/export history); purge() removes for real */
  remove: id => annotations.update(id, { deleted: true }),
  /** undo a soft delete (0.7.0 "Atsaukt") */
  restore: id => tx('annotations', 'readwrite', async s => {
    const cur = await wrap(s.annotations.get(id));
    if (!cur) return null;
    const next = { ...cur, updatedAt: now() };
    delete next.deleted;
    s.annotations.put(next);
    return next;
  }),
  purge: id => tx('annotations', 'readwrite', s => s.annotations.delete(id)),
  async bySource(sourceId, { deleted = false } = {}) {
    const list = await tx('annotations', 'readonly', s => s.annotations.index('sourceId').getAll(sourceId));
    return list.filter(a => deleted || !a.deleted).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },
  all: () => tx('annotations', 'readonly', s => s.annotations.getAll()),
};

// ---------- settings ----------
export const DEFAULTS = {
  furthestThresholdSec: 60, // phase 2: how far back a jump must go before "furthest position" is offered
  readerFont: 100,
  readerHideScans: false,
  readerTheme: 'light',     // phase 3: 'light' | 'sepia' | 'dark' (global); size/spacing/margins are per book
  notesSort: 'place',       // notes screen: 'place' | 'time'
  obsidianVault: 'Max',     // phase 5: vault for obsidian://new
  lastBackupAt: null,       // phase 5: last full backup (ISO)
  backupBannerUntil: null,  // phase 5: reminder dismissed until (ISO)
  audioRate: 1,
  appTheme: 'auto',         // phase 6: 'auto' (system) | 'light' | 'dark' – the app; the book page has readerTheme
  // noteDrafts: {[key]: draft} – 0.7.0, unsaved note sheets (js/drafts.js); this device only, not in backups
};
export const settings = {
  async get(key) {
    const r = await tx('settings', 'readonly', s => s.settings.get(key));
    return r ? r.value : DEFAULTS[key];
  },
  set: (key, value) => tx('settings', 'readwrite', s => s.settings.put({ key, value })),
  /** the stored value, or undefined when the key was never set (defaults not applied) */
  async stored(key) { const r = await tx('settings', 'readonly', s => s.settings.get(key)); return r ? r.value : undefined; },
  async all() {
    const rows = await tx('settings', 'readonly', s => s.settings.getAll());
    return { ...DEFAULTS, ...Object.fromEntries(rows.map(r => [r.key, r.value])) };
  },
};

// ---------- file-byte fallback (used by store.js) ----------
export const blobs = {
  get: key => tx('blobs', 'readonly', s => s.blobs.get(key)),
  set: (key, value) => tx('blobs', 'readwrite', s => s.blobs.put(value, key)),
  del: key => tx('blobs', 'readwrite', s => s.blobs.delete(key)),
};

/** Info for the settings screen and tests. */
export async function stats() {
  const [src, fl, an] = await Promise.all([sources.all(), files.all(), annotations.all()]);
  return { sources: src.length, files: fl.length, bytes: fl.reduce((n, f) => n + (f.size || 0), 0), annotations: an.filter(a => !a.deleted).length, schemaVersion: SCHEMA_VERSION };
}
