// Generates test fixtures: short MP3/WAV files and a minimal valid EPUB 3.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const JSZip = require('../vendor/jszip/jszip.min.js');

const zlib = require('zlib');
const DIR = path.join(__dirname, '.fixtures');

// Minimal PNG writer (RGB, horizontal stripes) so tests need no image library.
function png(w, h) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = b => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const band = Math.floor(y / (h / 6)) % 2;
    for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = band ? 0 : 200; raw[o + 1] = 122; raw[o + 2] = band ? 255 : 60;
    }
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function wav(file, seconds, freq) {
  const rate = 8000, n = rate * seconds;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * freq * i / rate)), 44 + i * 2);
  fs.writeFileSync(file, buf);
}

function audio(name, seconds, freq) {
  const out = path.join(DIR, name);
  if (fs.existsSync(out)) return out;
  if (name.endsWith('.mp3')) {
    try {
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${seconds}`, '-c:a', 'libmp3lame', '-b:a', '64k', out]);
      return out;
    } catch (e) {
      // no ffmpeg: fall back to a hand-written WAV
      const w = out.replace(/\.mp3$/, '.wav'); wav(w, seconds, freq); return w;
    }
  }
  wav(out, seconds, freq);
  return out;
}

const para = (ch, i) => `<p id="c${ch}p${i}">Nodaļa ${ch}, rindkopa ${i}. Šis ir pirmais teikums testa grāmatā. ` +
  'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. ' +
  'Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.</p>';

const xhtml = (title, body) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="lv" xml:lang="lv">
<head><meta charset="UTF-8"/><title>${title}</title></head>
<body>${body}</body></html>`;

async function epub() {
  const out = path.join(DIR, 'test-book.epub');
  if (fs.existsSync(out)) return out;
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`);
  zip.file('OEBPS/content.opf', `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="lv">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:12345678-1234-4234-8234-123456789abc</dc:identifier>
    <dc:title>Testa grāmata</dc:title>
    <dc:creator>Testa Autors</dc:creator>
    <dc:language>lv</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`);
  zip.file('OEBPS/nav.xhtml', xhtml('Saturs', `<nav epub:type="toc" id="toc"><h1>Saturs</h1><ol>
    <li><a href="ch1.xhtml">Pirmā nodaļa</a></li><li><a href="ch2.xhtml">Otrā nodaļa</a></li></ol></nav>`));
  for (const ch of [1, 2]) {
    const ps = Array.from({ length: 30 }, (_, i) => para(ch, i + 1)).join('\n');
    zip.file(`OEBPS/ch${ch}.xhtml`, xhtml(`Nodaļa ${ch}`, `<h1>${ch === 1 ? 'Pirmā' : 'Otrā'} nodaļa</h1>\n${ps}`));
  }
  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', mimeType: 'application/epub+zip' });
  fs.writeFileSync(out, buf);
  return out;
}

// "Gutenberg-style" EPUB: Gutenberg-like CSS and markup (fixed-width figure div, width/height attributes,
// a large illustration taller than a phone screen, pagebreaks, centered headings).
async function gutenbergStyleEpub() {
  const out = path.join(DIR, 'gutenberg-style.epub');
  if (fs.existsSync(out)) return out;
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`);
  zip.file('OEBPS/content.opf', `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:uuid:22222222-1234-4234-8234-123456789abc</dc:identifier>
    <dc:title>Gutenberg Style</dc:title><dc:creator>Anon</dc:creator><dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="css" href="pgepub.css" media-type="text/css"/>
    <item id="img" href="images/plate.png" media-type="image/png"/>
    <item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="c1"/></spine>
</package>`);
  zip.file('OEBPS/pgepub.css', `body { margin-left: 10%; margin-right: 10%; }
h1, h2 { text-align: center; clear: both; }
p { text-indent: 1.75em; margin-top: .51em; margin-bottom: .24em; text-align: justify; }
.figcenter { margin: auto; text-align: center; page-break-inside: avoid; max-width: 100%; }
img { max-width: 100%; height: auto; }
.pagenum { position: absolute; right: 4%; font-size: smaller; color: #777; }`);
  zip.file('OEBPS/nav.xhtml', xhtml('Contents', '<nav epub:type="toc"><ol><li><a href="ch1.xhtml">CHAPTER I.</a></li></ol></nav>'));
  zip.file('OEBPS/images/plate.png', png(800, 1200));
  const ps = Array.from({ length: 12 }, (_, i) => `<p>Paragraph ${i + 1}. It was a dark and stormy night; the rain fell in torrents, except at occasional intervals, when it was checked by a violent gust of wind.</p>`);
  zip.file('OEBPS/ch1.xhtml', `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en">
<head><meta charset="UTF-8"/><title>Chapter</title><link href="pgepub.css" rel="stylesheet" type="text/css"/></head>
<body><script>document.documentElement.setAttribute('data-book-script', 'ran')</script><h2>CHAPTER I.</h2>${ps.slice(0, 3).join('')}
<span class="pagenum" id="Page_5">[5]</span>
<div class="figcenter" id="plate" style="width: 800px;"><img src="images/plate.png" width="800" height="1200" alt="Plate"/></div>
${ps.slice(3).join('')}</body></html>`);
  fs.writeFileSync(out, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', mimeType: 'application/epub+zip' }));
  return out;
}

async function make() {
  fs.mkdirSync(DIR, { recursive: true });
  return {
    a1: audio('track-1.mp3', 3, 440),
    a2: audio('track-2.mp3', 3, 660),
    a3: audio('track-3.mp3', 3, 880),
    epub: await epub(),
    gutenberg: await gutenbergStyleEpub(),
  };
}

module.exports = { make, DIR };
