// File storage abstraction.
// Primary: OPFS (Origin Private File System).
//   - write via FileSystemFileHandle.createWritable() when available
//   - else via a Worker using createSyncAccessHandle() with chunked writes
// Fallback: IndexedDB Blob.
// Metadata (name, type, size, backend) is kept in IndexedDB kv under "file:<id>".
import { kv, blobs } from './db.js';

export const CHUNK = 4 * 1024 * 1024; // 4 MB slices – never read the whole file into memory
const DIR = 'files';

let backendPromise = null;

/** Which backend may be forced for testing: ?backend=opfs-writable|opfs-worker|idb */
function forcedBackend() {
  try {
    const q = new URLSearchParams(location.search).get('backend');
    if (q) return q;
    return localStorage.getItem('folio-backend');
  } catch { return null; }
}

export async function capabilities() {
  const caps = {
    opfs: false,
    createWritable: typeof FileSystemFileHandle !== 'undefined' && 'createWritable' in FileSystemFileHandle.prototype,
    syncAccessHandle: typeof FileSystemFileHandle !== 'undefined' && 'createSyncAccessHandle' in FileSystemFileHandle.prototype,
    // createSyncAccessHandle is only exposed in workers; on the main thread its absence is normal.
    worker: typeof Worker !== 'undefined',
    indexedDB: typeof indexedDB !== 'undefined',
    opfsError: null,
  };
  try {
    if (navigator.storage?.getDirectory) { await navigator.storage.getDirectory(); caps.opfs = true; }
  } catch (e) { caps.opfsError = String(e); }
  return caps;
}

async function detectBackend() {
  const forced = forcedBackend();
  const caps = await capabilities();
  if (forced === 'idb') return 'idb';
  if (caps.opfs) {
    if (forced === 'opfs-worker') return 'opfs-worker';
    if (caps.createWritable && forced !== 'opfs-worker') return 'opfs-writable';
    if (caps.worker) {
      // Probe that the worker really can open a sync access handle.
      try { await workerCall({ op: 'probe' }); return 'opfs-worker'; } catch (e) { console.warn('worker probe failed', e); }
    }
  }
  return 'idb';
}

/** Returns the backend name that new writes go to. */
export function backend() {
  if (!backendPromise) backendPromise = detectBackend();
  return backendPromise;
}

const safeName = id => String(id).replace(/[^\w.-]/g, '_');

async function dir() {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(DIR, { create: true });
}

let worker = null;
let seq = 0;
const pending = new Map();
function workerCall(msg, onProgress) {
  if (!worker) {
    worker = new Worker(new URL('./store-worker.js', import.meta.url));
    worker.onmessage = ({ data }) => {
      const p = pending.get(data.seq);
      if (!p) return;
      if (data.type === 'progress') p.onProgress?.(data.written, data.total);
      else if (data.type === 'done') { pending.delete(data.seq); p.resolve(data); }
      else if (data.type === 'error') { pending.delete(data.seq); p.reject(new Error(data.error)); }
    };
    worker.onerror = e => {
      for (const p of pending.values()) p.reject(new Error('Worker error: ' + (e.message || e)));
      pending.clear();
    };
  }
  return new Promise((resolve, reject) => {
    const s = ++seq;
    pending.set(s, { resolve, reject, onProgress });
    worker.postMessage({ ...msg, seq: s });
  });
}

async function writeWritable(name, file, onProgress) {
  const d = await dir();
  const fh = await d.getFileHandle(name, { create: true });
  const w = await fh.createWritable({ keepExistingData: false });
  try {
    let written = 0;
    for (let at = 0; at < file.size; at += CHUNK) {
      const chunk = file.slice(at, Math.min(at + CHUNK, file.size));
      await w.write(chunk);
      written += chunk.size;
      onProgress?.(written, file.size);
    }
    await w.close();
  } catch (e) {
    try { await w.abort(); } catch {}
    throw e;
  }
}

/**
 * Store a File/Blob under id. onProgress(written, total).
 * Returns metadata {id, name, type, size, backend, added}.
 */
export async function put(id, file, onProgress) {
  const be = await backend();
  const name = safeName(id);
  onProgress?.(0, file.size);
  if (be === 'opfs-writable') await writeWritable(name, file, onProgress);
  else if (be === 'opfs-worker') await workerCall({ op: 'write', name, dir: DIR, file, chunk: CHUNK }, onProgress);
  else { await blobs.set(id, file); onProgress?.(file.size, file.size); }
  const meta = {
    id, name: file.name || id, type: file.type || '', size: file.size,
    backend: be, added: new Date().toISOString(),
  };
  await kv.set('file:' + id, meta);
  return meta;
}

export async function meta(id) {
  return kv.get('file:' + id);
}

/** Returns a File (OPFS) or Blob (IndexedDB). Throws if missing. */
export async function getFile(id) {
  const m = await meta(id);
  const be = m?.backend ?? await backend();
  if (be === 'idb') {
    const b = await blobs.get(id);
    if (!b) throw new Error('Nav atrasts: ' + id);
    return b;
  }
  const d = await dir();
  const fh = await d.getFileHandle(safeName(id));
  return fh.getFile();
}

export async function remove(id) {
  const m = await meta(id);
  const be = m?.backend ?? await backend();
  if (be === 'idb') await blobs.del(id);
  else {
    try { const d = await dir(); await d.removeEntry(safeName(id)); } catch (e) { if (e.name !== 'NotFoundError') throw e; }
  }
  await kv.del('file:' + id);
}
export { remove as delete };

/** List stored file metadata, optionally filtered by id prefix. */
export async function list(prefix = '') {
  const keys = (await kv.keys()).filter(k => typeof k === 'string' && k.startsWith('file:' + prefix));
  const out = [];
  for (const k of keys) { const m = await kv.get(k); if (m) out.push(m); }
  out.sort((a, b) => a.added.localeCompare(b.added));
  return out;
}

export async function estimate() {
  if (!navigator.storage?.estimate) return null;
  return navigator.storage.estimate();
}

export async function persisted() {
  return navigator.storage?.persisted ? navigator.storage.persisted() : null;
}

export async function persist() {
  return navigator.storage?.persist ? navigator.storage.persist() : null;
}
