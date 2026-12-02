// Tiny static file server for local testing: node tests/serve.js [port]
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.md': 'text/markdown; charset=utf-8',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.m4b': 'audio/mp4', '.wav': 'audio/wav', '.epub': 'application/epub+zip',
  '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.ttf': 'font/ttf',
};

// opts.swSuffix(): text appended to sw.js (tests simulate a new app version with it)
function createServer(root = ROOT, opts = {}) {
  return http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(root, p);
    if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404).end('not found'); return; }
      const suffix = p === '/sw.js' && opts.swSuffix?.();
      if (suffix) {
        const body = Buffer.concat([fs.readFileSync(file), Buffer.from(suffix)]);
        res.writeHead(200, { 'Content-Type': TYPES['.js'], 'Content-Length': body.length, 'Cache-Control': 'no-cache' }).end(body);
        return;
      }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-cache' });
      fs.createReadStream(file).pipe(res);
    });
  });
}

module.exports = { createServer, ROOT };

if (require.main === module) {
  const port = +process.argv[2] || 8080;
  createServer().listen(port, () => console.log(`Folio: http://localhost:${port}/`));
}
