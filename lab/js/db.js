// Minimal IndexedDB wrapper. One database "folio" with stores:
//   kv     – key/value (positions, settings, file metadata)   out-of-line keys
//   notes  – notes (audio + epub)                              autoIncrement id
//   log    – event log                                         autoIncrement id
//   blobs  – IndexedDB fallback file storage                  out-of-line keys
const DB_NAME = 'folio';
const DB_VERSION = 1;
let dbp = null;

export function openDB() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('notes')) db.createObjectStore('notes', { keyPath: 'id', autoIncrement: true });
      if (!db.objectStoreNames.contains('log')) db.createObjectStore('log', { keyPath: 'id', autoIncrement: true });
      if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(store, mode, fn) {
  const db = await openDB();
  const t = db.transaction(store, mode);
  const result = fn(t.objectStore(store));
  const value = await (result instanceof IDBRequest ? wrap(result) : result);
  await new Promise((resolve, reject) => {
    t.oncomplete = resolve; t.onerror = () => reject(t.error); t.onabort = () => reject(t.error);
  });
  return value;
}

export const kv = {
  get: key => tx('kv', 'readonly', s => s.get(key)),
  set: (key, value) => tx('kv', 'readwrite', s => s.put(value, key)),
  del: key => tx('kv', 'readwrite', s => s.delete(key)),
  keys: () => tx('kv', 'readonly', s => s.getAllKeys()),
};

export const notes = {
  add: note => tx('notes', 'readwrite', s => s.add({ created: new Date().toISOString(), ...note })),
  put: note => tx('notes', 'readwrite', s => s.put(note)),
  del: id => tx('notes', 'readwrite', s => s.delete(id)),
  all: () => tx('notes', 'readonly', s => s.getAll()),
  async where(pred) { return (await notes.all()).filter(pred); },
};

export const log = {
  add: (type, detail = '') => tx('log', 'readwrite', s => s.add({ ts: new Date().toISOString(), type, detail: String(detail) })),
  all: () => tx('log', 'readonly', s => s.getAll()),
  clear: () => tx('log', 'readwrite', s => s.clear()),
};

export const blobs = {
  get: key => tx('blobs', 'readonly', s => s.get(key)),
  set: (key, value) => tx('blobs', 'readwrite', s => s.put(value, key)),
  del: key => tx('blobs', 'readwrite', s => s.delete(key)),
};
