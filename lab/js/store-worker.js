// Worker: writes a File into OPFS with createSyncAccessHandle(), in chunks.
// The File object is passed by reference (structured clone of a File does not copy its bytes);
// we read it in CHUNK-sized slices so the whole file is never in memory.
self.onmessage = async ({ data }) => {
  const { seq, op } = data;
  let handle = null;
  try {
    const root = await navigator.storage.getDirectory();
    if (op === 'probe') {
      const d = await root.getDirectoryHandle('files', { create: true });
      const fh = await d.getFileHandle('.probe', { create: true });
      const h = await fh.createSyncAccessHandle();
      h.close();
      await d.removeEntry('.probe');
      self.postMessage({ seq, type: 'done' });
      return;
    }
    if (op === 'write') {
      const { name, dir, file, chunk } = data;
      const d = await root.getDirectoryHandle(dir, { create: true });
      const fh = await d.getFileHandle(name, { create: true });
      handle = await fh.createSyncAccessHandle();
      handle.truncate(0);
      let at = 0;
      let lastPost = 0;
      while (at < file.size) {
        const buf = new Uint8Array(await file.slice(at, Math.min(at + chunk, file.size)).arrayBuffer());
        let off = 0;
        while (off < buf.length) {
          const n = handle.write(off ? buf.subarray(off) : buf, { at: at + off });
          if (!n) throw new Error('write returned 0 bytes');
          off += n;
        }
        at += buf.length;
        const now = Date.now();
        if (now - lastPost > 100 || at >= file.size) { self.postMessage({ seq, type: 'progress', written: at, total: file.size }); lastPost = now; }
      }
      handle.flush();
      const size = handle.getSize();
      handle.close(); handle = null;
      if (size !== file.size) throw new Error(`size mismatch ${size} != ${file.size}`);
      self.postMessage({ seq, type: 'done', size });
      return;
    }
    throw new Error('unknown op ' + op);
  } catch (e) {
    try { handle?.close(); } catch {}
    self.postMessage({ seq, type: 'error', error: `${e.name || 'Error'}: ${e.message || e}` });
  }
};
