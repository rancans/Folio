// Generates test fixtures: short MP3/WAV files and a minimal valid EPUB 3.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const JSZip = require('./vendor/jszip/jszip.min.js') // test-only dependency, not shipped;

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

// Calibre/retail-style EPUB 2: titlepage.xhtml with an SVG-wrapped cover image (100% x 100%, viewBox),
// NCX toc, external stylesheet with an embedded font, chapters with Calibre class names, OPF at the zip root,
// and one dangling manifest item.
function coverImage() {
  const out = path.join(DIR, 'cover.jpeg');
  if (!fs.existsSync(out)) {
    try {
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=600x900:rate=1', '-frames:v', '1', out]);
    } catch { return { data: png(600, 900), name: 'cover.png', type: 'image/png' }; }
  }
  return { data: fs.readFileSync(out), name: 'cover.jpeg', type: 'image/jpeg' };
}
const FONT = ['/usr/share/fonts/truetype/crosextra/Caladea-Regular.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf'].find(f => fs.existsSync(f));

async function calibreStyleEpub() {
  const out = path.join(DIR, 'calibre-style.epub');
  if (fs.existsSync(out)) return out;
  const cover = coverImage();
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
   <rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`);
  zip.file('content.opf', `<?xml version='1.0' encoding='utf-8'?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uuid_id" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:title>Ignition Style Test</dc:title>
    <dc:creator opf:role="aut">Test Author</dc:creator>
    <dc:identifier id="uuid_id" opf:scheme="uuid">33333333-1234-4234-8234-123456789abc</dc:identifier>
    <dc:language>en</dc:language>
    <meta name="cover" content="cover"/>
  </metadata>
  <manifest>
    <item href="images/missing-ornament.png" id="dangling" media-type="image/png"/>
    <item href="${cover.name}" id="cover" media-type="${cover.type}"/>
    <item href="titlepage.xhtml" id="titlepage" media-type="application/xhtml+xml"/>
    <item href="text/part0001.html" id="html1" media-type="application/xhtml+xml"/>
    <item href="text/part0002.html" id="html2" media-type="application/xhtml+xml"/>
    <item href="stylesheet.css" id="css" media-type="text/css"/>
    <item href="page_styles.css" id="page_css" media-type="text/css"/>
    ${FONT ? '<item href="fonts/BookFont.ttf" id="font" media-type="application/x-font-truetype"/>' : ''}
    <item href="toc.ncx" id="ncx" media-type="application/x-dtbncx+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="titlepage"/>
    <itemref idref="html1"/>
    <itemref idref="html2"/>
  </spine>
  <guide><reference href="titlepage.xhtml" title="Cover" type="cover"/></guide>
</package>`);
  zip.file('toc.ncx', `<?xml version='1.0' encoding='utf-8'?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1" xml:lang="en">
  <head><meta content="33333333-1234-4234-8234-123456789abc" name="dtb:uid"/><meta content="2" name="dtb:depth"/></head>
  <docTitle><text>Ignition Style Test</text></docTitle>
  <navMap>
    <navPoint id="n1" playOrder="1"><navLabel><text>Chapter 1. How It Started</text></navLabel><content src="text/part0001.html"/></navPoint>
    <navPoint id="n2" playOrder="2"><navLabel><text>Chapter 2. Peroxide</text></navLabel><content src="text/part0002.html"/></navPoint>
  </navMap>
</ncx>`);
  zip.file('titlepage.xhtml', `<?xml version='1.0' encoding='utf-8'?>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en">
    <head>
        <meta http-equiv="Content-Type" content="text/html; charset=UTF-8"/>
        <meta name="calibre:cover" content="true"/>
        <title>Cover</title>
        <style type="text/css" title="override_css">
            @page {padding: 0pt; margin:0pt}
            body { text-align: center; padding:0pt; margin: 0pt; }
        </style>
    </head>
    <body>
        <div>
            <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="100%" height="100%" viewBox="0 0 600 900" preserveAspectRatio="none">
                <image width="600" height="900" xlink:href="${cover.name}"/>
            </svg>
        </div>
    </body>
</html>`);
  zip.file('stylesheet.css', `${FONT ? `@font-face { font-family: "BookFont"; src: url(fonts/BookFont.ttf); }` : ''}
.calibre { display: block; font-family: "BookFont", serif; font-size: 1em; padding-left: 0; padding-right: 0; margin: 0 5pt; }
.calibre1 { display: block; font-size: 1.5em; font-weight: bold; line-height: 1.2; margin: 0.83em 0; text-align: center; }
.calibre2 { display: block; text-align: justify; text-indent: 1.5em; margin: 0; line-height: 1.3; }`);
  zip.file('page_styles.css', '@page { margin-bottom: 5pt; margin-top: 5pt; }');
  if (FONT) zip.file('fonts/BookFont.ttf', fs.readFileSync(FONT));
  zip.file(cover.name, cover.data);
  // note: images/missing-ornament.png is listed in the manifest but intentionally absent (happens in retail EPUBs)
  const chap = (n, title) => `<?xml version='1.0' encoding='utf-8'?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>${title}</title><meta http-equiv="Content-Type" content="text/html; charset=utf-8"/>
  <link href="../stylesheet.css" rel="stylesheet" type="text/css"/><link href="../page_styles.css" rel="stylesheet" type="text/css"/></head>
  <body class="calibre"><h1 class="calibre1" id="ch${n}">${title}</h1>
  ${Array.from({ length: 25 }, (_, i) => `<p class="calibre2">Ch${n} paragraph ${i + 1}. Liquid propellants were tried in every combination imaginable; most of them burned, some of them exploded, and a few of them did both at the wrong time.</p>`).join('\n  ')}
  </body></html>`;
  zip.file('text/part0001.html', chap(1, 'Chapter 1. How It Started'));
  zip.file('text/part0002.html', chap(2, 'Chapter 2. Peroxide'));
  fs.writeFileSync(out, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', mimeType: 'application/epub+zip' }));
  return out;
}

// Scanned-book style EPUBs: page images with an OCR text layer that the book's own CSS hides.
function pageJpeg(name, color) {
  const out = path.join(DIR, name);
  if (!fs.existsSync(out)) {
    try {
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:size=600x900`, '-frames:v', '1', out]);
    } catch { return { data: png(600, 900), type: 'image/png' }; }
  }
  return { data: fs.readFileSync(out), type: 'image/jpeg' };
}

function scanEpubBase(title, uuid, layoutMeta, items, spine) {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`);
  zip.file('OEBPS/content.opf', `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:uuid:${uuid}</dc:identifier><dc:title>${title}</dc:title><dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>${layoutMeta}
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    ${items.map(([id, href, type]) => `<item id="${id}" href="${href}" media-type="${type}"/>`).join('\n    ')}
  </manifest>
  <spine>${spine.map(id => `<itemref idref="${id}"/>`).join('')}</spine>
</package>`);
  zip.file('OEBPS/nav.xhtml', xhtml('Contents', `<nav epub:type="toc"><ol>${spine.map((id, i) => `<li><a href="${items.find(x => x[0] === id)[1]}">Page ${i + 1}</a></li>`).join('')}</ol></nav>`));
  return zip;
}

// (1) fixed layout: page JPG + absolutely positioned, invisible OCR text
async function fxlOcrEpub() {
  const out = path.join(DIR, 'fxl-ocr.epub');
  if (fs.existsSync(out)) return out;
  const pages = [1, 2];
  const zip = scanEpubBase('FXL OCR Test', '44444444-1234-4234-8234-123456789abc',
    '\n    <meta property="rendition:layout">pre-paginated</meta><meta property="rendition:spread">none</meta>',
    pages.flatMap(n => [[`p${n}`, `page${n}.xhtml`, 'application/xhtml+xml'], [`img${n}`, `page${n}.jpg`, 'image/jpeg']]),
    pages.map(n => `p${n}`));
  for (const n of pages) {
    zip.file(`OEBPS/page${n}.jpg`, pageJpeg(`scan${n}.jpg`, n === 1 ? 'khaki' : 'tan').data);
    zip.file(`OEBPS/page${n}.xhtml`, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
<head><meta charset="UTF-8"/><meta name="viewport" content="width=600, height=900"/><title>Page ${n}</title>
<style>
  html, body { margin: 0; padding: 0; width: 600px; height: 900px; }
  body { position: relative; }
  img.page { position: absolute; left: 0; top: 0; width: 600px; height: 900px; }
  .ocr { position: absolute; color: transparent; font-size: 22px; white-space: nowrap; }
  .ocr2 { position: absolute; opacity: 0; font-size: 22px; white-space: nowrap; }
</style></head>
<body><img class="page" src="page${n}.jpg" alt=""/>
<div class="ocr" id="t1" style="left:40px; top:60px">FXL hidden OCR line one page ${n}</div>
<span class="ocr2" id="t2" style="left:40px; top:120px">FXL hidden OCR line two page ${n}</span>
</body></html>`);
  }
  fs.writeFileSync(out, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', mimeType: 'application/epub+zip' }));
  return out;
}

// (2) reflowable: each page is an <img> followed by OCR text hidden with the book's CSS in four ways
async function reflowOcrEpub() {
  const out = path.join(DIR, 'reflow-ocr.epub');
  if (fs.existsSync(out)) return out;
  const zip = scanEpubBase('Reflow OCR Test', '55555555-1234-4234-8234-123456789abc', '',
    [['c1', 'chapter.xhtml', 'application/xhtml+xml'], ['css', 'ocr.css', 'text/css'], ['img1', 'page1.jpg', 'image/jpeg'], ['img2', 'wide.png', 'image/png']], ['c1']);
  zip.file('OEBPS/page1.jpg', pageJpeg('scan1.jpg', 'khaki').data);
  zip.file('OEBPS/wide.png', png(400, 200)); // an illustration, not a page scan
  zip.file('OEBPS/ocr.css', `.pageimg { display: block; width: 100%; height: auto; }
.pg { position: relative; }
.ocr-none { display: none; }
.ocr-vis { visibility: hidden; }
.ocr-abs { position: absolute; left: 0; top: 0; opacity: 0; }
.ocr-transparent { color: transparent; }`);
  zip.file('OEBPS/chapter.xhtml', `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
<head><meta charset="UTF-8"/><title>Scan</title><link rel="stylesheet" type="text/css" href="ocr.css"/></head>
<body><p id="vis">Visible intro paragraph.</p>
<div class="pg"><img class="pageimg" src="page1.jpg" alt="Picture #1"/><img id="wide" src="wide.png" alt="Picture #2"/>
<p class="ocr-none" id="n1">OCR hidden with display none.</p>
<p class="ocr-vis" id="v1">OCR hidden with visibility hidden.</p>
<p class="ocr-abs" id="a1">OCR hidden with position absolute and opacity zero.</p>
<p class="ocr-transparent" id="c1">OCR hidden with transparent colour.</p></div>
</body></html>`);
  fs.writeFileSync(out, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', mimeType: 'application/epub+zip' }));
  return out;
}

// EPUB 3 with a nested TOC and a page-list: <span epub:type="pagebreak" id="p12" title="12"/> markers,
// print pages 1..36 over three chapters (12 per chapter).
async function pagedEpub() {
  const out = path.join(DIR, 'paged.epub');
  if (fs.existsSync(out)) return out;
  const zip = scanEpubBase('Paged Book', '66666666-1234-4234-8234-123456789abc', '',
    [1, 2, 3].map(n => [`c${n}`, `ch${n}.xhtml`, 'application/xhtml+xml']), ['c1', 'c2', 'c3']);
  const titles = ['Part One: Beginnings', 'Second Chapter', 'Third Chapter'];
  zip.file('OEBPS/nav.xhtml', xhtml('Contents', `<nav epub:type="toc" id="toc"><ol>
    <li><a href="ch1.xhtml">${titles[0]}</a><ol><li><a href="ch2.xhtml">${titles[1]}</a></li></ol></li>
    <li><a href="ch3.xhtml">${titles[2]}</a></li></ol></nav>
  <nav epub:type="page-list" hidden="hidden"><ol>${Array.from({ length: 36 }, (_, i) => i + 1)
    .map(p => `<li><a href="ch${Math.ceil(p / 12)}.xhtml#p${p}">${p}</a></li>`).join('')}</ol></nav>`));
  for (const n of [1, 2, 3]) {
    let body = `<h1>${titles[n - 1]}</h1>`;
    for (let p = (n - 1) * 12 + 1; p <= n * 12; p++) {
      body += `<span epub:type="pagebreak" id="p${p}" title="${p}"/>`;
      body += Array.from({ length: 4 }, (_, k) => `<p id="pg${p}-${k}">Print page ${p}, paragraph ${k + 1}. The quick brown fox jumps over the lazy dog, again and again, so that every print page fills a good part of a phone screen.</p>`).join('');
    }
    zip.file(`OEBPS/ch${n}.xhtml`, xhtml(titles[n - 1], body));
  }
  fs.writeFileSync(out, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', mimeType: 'application/epub+zip' }));
  return out;
}

// EPUB 3 with a cover image (manifest item properties="cover-image") – library cover extraction
async function coverEpub() {
  const out = path.join(DIR, 'cover-book.epub');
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
    <dc:identifier id="bookid">urn:uuid:22345678-1234-4234-8234-123456789abc</dc:identifier>
    <dc:title>Vāka grāmata</dc:title>
    <dc:creator>Anna Bērziņa</dc:creator>
    <dc:language>lv</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="ch1"/></spine>
</package>`);
  zip.file('OEBPS/nav.xhtml', xhtml('Saturs', `<nav epub:type="toc" id="toc"><ol><li><a href="ch1.xhtml">Vienīgā nodaļa</a></li></ol></nav>`));
  zip.file('OEBPS/cover.png', png(300, 450));
  zip.file('OEBPS/ch1.xhtml', xhtml('Nodaļa', `<h1>Vienīgā nodaļa</h1>\n${Array.from({ length: 10 }, (_, i) => para(1, i + 1)).join('\n')}`));
  fs.writeFileSync(out, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', mimeType: 'application/epub+zip' }));
  return out;
}

// EPUB with 40 chapters: the contents list must scroll inside its sheet
async function manyChaptersEpub() {
  const out = path.join(DIR, 'many-chapters.epub');
  if (fs.existsSync(out)) return out;
  const zip = new JSZip();
  const N = 40, ids = Array.from({ length: N }, (_, i) => i + 1);
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`);
  zip.file('OEBPS/content.opf', `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="lv">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:32345678-1234-4234-8234-123456789abc</dc:identifier>
    <dc:title>Daudz nodaļu</dc:title><dc:language>lv</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    ${ids.map(i => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`).join('\n    ')}</manifest>
  <spine>${ids.map(i => `<itemref idref="c${i}"/>`).join('')}</spine>
</package>`);
  zip.file('OEBPS/nav.xhtml', xhtml('Saturs', `<nav epub:type="toc" id="toc"><ol>${ids.map(i => `<li><a href="c${i}.xhtml">Nodaļa numur ${i}</a></li>`).join('')}</ol></nav>`));
  for (const i of ids) zip.file(`OEBPS/c${i}.xhtml`, xhtml(`N${i}`, `<h1>Nodaļa numur ${i}</h1>\n${para(i, 1)}`));
  fs.writeFileSync(out, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', mimeType: 'application/epub+zip' }));
  return out;
}

// MP3 with ID3v2 tags (album/artist/title), the first one with embedded front-cover art
function taggedMp3(name, seconds, freq, title, withCover) {
  const out = path.join(DIR, name);
  if (fs.existsSync(out)) return out;
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${seconds}`];
  if (withCover) {
    const pngFile = path.join(DIR, 'audio-cover.png');
    fs.writeFileSync(pngFile, png(200, 200));
    args.push('-i', pngFile, '-map', '0:a', '-map', '1:v', '-c:v', 'png', '-disposition:v', 'attached_pic', '-metadata:s:v', 'comment=Cover (front)');
  }
  args.push('-c:a', 'libmp3lame', '-b:a', '64k', '-id3v2_version', '3',
    '-metadata', `title=${title}`, '-metadata', 'album=Testa audiogrāmata', '-metadata', 'artist=Jānis Lasītājs', out);
  execFileSync('ffmpeg', args);
  return out;
}

// M4B (AAC in MP4) with iTunes-style tags
function taggedM4b(name) {
  const out = path.join(DIR, name);
  if (fs.existsSync(out)) return out;
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=500:duration=3',
    '-c:a', 'aac', '-b:a', '64k', '-metadata', 'title=M4B nodaļa', '-metadata', 'album=M4B grāmata', '-metadata', 'artist=Līga Autore', '-f', 'ipod', out]);
  return out;
}

// M4B with 3 chapters (0–4 s "Ievads", 4–8 s "Otrā nodaļa", 8–12 s "Beigas"); moov is written at the end.
// ffmpeg writes both a Nero `chpl` atom and a QuickTime chapter text track; `-movflags disable_chpl` → text track only.
function chapteredM4b(name, qtOnly) {
  const out = path.join(DIR, name);
  if (fs.existsSync(out)) return out;
  const meta = path.join(DIR, 'chapters.ffmeta');
  fs.writeFileSync(meta, ';FFMETADATA1\ntitle=Nodaļu grāmata\nalbum=Nodaļu grāmata\nartist=Ilze Stāstniece\n' +
    [['Ievads', 0], ['Otrā nodaļa', 4000], ['Beigas', 8000]].map(([t, s]) => `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${s}\nEND=${s + 4000}\ntitle=${t}\n`).join(''));
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=400:duration=12', '-i', meta,
    '-map', '0:a', '-map_metadata', '1', '-c:a', 'aac', '-b:a', '48k', ...(qtOnly ? ['-movflags', 'disable_chpl'] : []), '-f', 'ipod', out]);
  return out;
}

// Public-domain prose (Jane Austen, Pride and Prejudice, 1813) for reader screenshots and theme tests: three
// chapters, black text hard-coded in the book's CSS (sepia/dark must still recolour it), no page list.
const PP = [
  'It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife.',
  'However little known the feelings or views of such a man may be on his first entering a neighbourhood, this truth is so well fixed in the minds of the surrounding families, that he is considered as the rightful property of some one or other of their daughters.',
  '“My dear Mr. Bennet,” said his lady to him one day, “have you heard that Netherfield Park is let at last?”',
  'Mr. Bennet replied that he had not.',
  '“But it is,” returned she; “for Mrs. Long has just been here, and she told me all about it.”',
  'Mr. Bennet made no answer.',
  '“Do not you want to know who has taken it?” cried his wife impatiently.',
  '“You want to tell me, and I have no objection to hearing it.”',
  'This was invitation enough.',
  '“Why, my dear, you must know, Mrs. Long says that Netherfield is taken by a young man of large fortune from the north of England; that he came down on Monday in a chaise and four to see the place, and was so much delighted with it that he agreed with Mr. Morris immediately; that he is to take possession before Michaelmas, and some of his servants are to be in the house by the end of next week.”',
  '“What is his name?”',
  '“Bingley.”',
  '“Is he married or single?”',
  '“Oh! single, my dear, to be sure! A single man of large fortune; four or five thousand a year. What a fine thing for our girls!”',
];
async function proseEpub() {
  const out = path.join(DIR, 'pride.epub');
  if (fs.existsSync(out)) return out;
  const zip = scanEpubBase('Pride and Prejudice', '77777777-1234-4234-8234-123456789abc', '<dc:creator>Jane Austen</dc:creator>',
    [['css', 'style.css', 'text/css'], ...[1, 2, 3].map(n => [`c${n}`, `ch${n}.xhtml`, 'application/xhtml+xml'])], ['c1', 'c2', 'c3']);
  zip.file('OEBPS/style.css', 'body { color: #000000; } p { color: #000000; margin: 0 0 .6em; } h2 { font-size: .8em; letter-spacing: .05em; text-transform: uppercase; color: #333; }');
  zip.file('OEBPS/nav.xhtml', xhtml('Contents', `<nav epub:type="toc"><ol>${[1, 2, 3].map(n => `<li><a href="ch${n}.xhtml">Chapter ${n}</a></li>`).join('')}</ol></nav>`));
  for (const n of [1, 2, 3]) {
    const paras = Array.from({ length: 3 }, () => PP).flat();
    zip.file(`OEBPS/ch${n}.xhtml`, xhtml(`Chapter ${n}`, `<link rel="stylesheet" href="style.css"/><h2>Chapter ${n}</h2>` +
      paras.map((t, i) => `<p id="c${n}p${i + 1}">${t.replace(/&/g, '&amp;')}</p>`).join('')).replace('lang="lv" xml:lang="lv"', 'lang="en" xml:lang="en"'));
  }
  fs.writeFileSync(out, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', mimeType: 'application/epub+zip' }));
  return out;
}

// ---------------------------------------------------------------- PDF (phase 6b)
// Minimal PDF writer: objects + xref, so tests need no PDF tool. opts: {title, author, pages: [{text: [lines], image}],
// outline: [{title, page}], padMB} – text uses the standard Helvetica font (not embedded: pdf.js needs its
// standard font data, which also checks the offline copy); image = {w, h, rgb Buffer} drawn full page (a "scan").
function makePdf(file, { title, author, pages, outline = [], padMB = 0 }) {
  const objs = []; // index = object number - 1
  const add = body => { objs.push(body); return objs.length; };
  const ref = n => `${n} 0 R`;
  const esc = t => String(t).replace(/[\\()]/g, c => '\\' + c);
  const catalog = add(null), pagesObj = add(null), font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const W = 420, H = 595;
  const pageNums = [];
  for (const pg of pages) {
    let content = '', res = `/Font << /F1 ${ref(font)} >>`;
    if (pg.image) {
      const { w, h, rgb } = pg.image;
      const data = zlib.deflateSync(rgb);
      const img = add({ dict: `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${data.length} >>`, data });
      res += ` /XObject << /Im1 ${ref(img)} >>`;
      content += `q ${W} 0 0 ${H} 0 0 cm /Im1 Do Q\n`;
    }
    if (pg.text?.length) {
      content += 'BT /F1 11 Tf 36 545 Td 16 TL\n';
      pg.text.forEach((l, i) => { content += `${i ? 'T* ' : ''}(${esc(l)}) Tj\n`; });
      content += 'ET\n';
    }
    const buf = Buffer.from(content, 'latin1');
    const c = add({ dict: `<< /Length ${buf.length} >>`, data: buf });
    pageNums.push(add(`<< /Type /Page /Parent ${ref(pagesObj)} /MediaBox [0 0 ${W} ${H}] /Resources << ${res} >> /Contents ${ref(c)} >>`));
  }
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${pageNums.map(ref).join(' ')}] /Count ${pageNums.length} >>`;
  let outlineRef = '';
  if (outline.length) {
    const root = add(null);
    const items = outline.map(() => add(null));
    outline.forEach((o, i) => {
      objs[items[i] - 1] = `<< /Title (${esc(o.title)}) /Parent ${ref(root)} /Dest [${ref(pageNums[o.page - 1])} /XYZ 0 ${H} 0]` +
        (i ? ` /Prev ${ref(items[i - 1])}` : '') + (i < items.length - 1 ? ` /Next ${ref(items[i + 1])}` : '') + ' >>';
    });
    objs[root - 1] = `<< /Type /Outlines /First ${ref(items[0])} /Last ${ref(items.at(-1))} /Count ${items.length} >>`;
    outlineRef = ` /Outlines ${ref(root)} /PageMode /UseOutlines`;
  }
  if (padMB) { // an unused big stream: the reader must not read it
    const data = Buffer.alloc(padMB * 1024 * 1024, 0x20);
    add({ dict: `<< /Length ${data.length} >>`, data });
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${ref(pagesObj)}${outlineRef} >>`;
  const info = add(`<< /Title (${esc(title)}) /Author (${esc(author)}) /Producer (Folio tests) >>`);
  const parts = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let off = parts[0].length;
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(off);
    const b = typeof o === 'string' ? Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, 'latin1')
      : Buffer.concat([Buffer.from(`${i + 1} 0 obj\n${o.dict}\nstream\n`, 'latin1'), o.data, Buffer.from('\nendstream\nendobj\n', 'latin1')]);
    parts.push(b); off += b.length;
  });
  const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('') +
    `trailer\n<< /Size ${objs.length + 1} /Root ${ref(catalog)} /Info ${ref(info)} >>\nstartxref\n${off}\n%%EOF\n`;
  parts.push(Buffer.from(xref, 'latin1'));
  fs.writeFileSync(file, Buffer.concat(parts));
  return file;
}
const LOREM = ['It is a truth universally acknowledged, that a single man in', 'possession of a good fortune, must be in want of a wife.',
  'However little known the feelings or views of such a man may be', 'on his first entering a neighbourhood, this truth is so well fixed.'];
/** 12 pages of text, outline Ievads (1) / Otra dala (5) / Beigas (10); each page has the word "marker<N>" */
function textPdf() {
  const out = path.join(DIR, 'text-book.pdf');
  if (fs.existsSync(out)) return out;
  const pages = Array.from({ length: 12 }, (_, i) => ({ text: [`Page ${i + 1} heading marker${i + 1}`, '', ...LOREM, '', `Closing line of page ${i + 1}.`] }));
  return makePdf(out, { title: 'Teksta PDF', author: 'Testa Autors', pages, outline: [{ title: 'Ievads', page: 1 }, { title: 'Otra dala', page: 5 }, { title: 'Beigas', page: 10 }] });
}
/** 4 pages that are only images ("scans", no text layer); no metadata title → the file name */
function scanPdf() {
  const out = path.join(DIR, 'skenets-dokuments.pdf');
  if (fs.existsSync(out)) return out;
  const w = 210, h = 297;
  const pages = Array.from({ length: 4 }, (_, p) => {
    const rgb = Buffer.alloc(w * h * 3, 0xF4);
    for (let y = 30; y < h - 30; y += 12) for (let x = 25; x < w - 25 - ((y * 7 + p * 13) % 50); x++) { const o = (y * w + x) * 3; rgb[o] = rgb[o + 1] = rgb[o + 2] = 0x30; rgb[o + w * 3] = rgb[o + w * 3 + 1] = rgb[o + w * 3 + 2] = 0x30; }
    return { image: { w, h, rgb } };
  });
  return makePdf(out, { title: '', author: '', pages });
}
/** a 30 MB PDF (2 text pages + an unused 30 MB stream): opening it must read only a little */
function bigPdf() {
  const out = path.join(DIR, 'liels.pdf');
  if (fs.existsSync(out)) return out;
  return makePdf(out, { title: 'Liels PDF', author: '', pages: [{ text: ['Big file, page 1'] }, { text: ['Big file, page 2'] }], padMB: 30 });
}

async function make() {
  fs.mkdirSync(DIR, { recursive: true });
  return {
    a1: audio('track-1.mp3', 3, 440),
    a2: audio('track-2.mp3', 3, 660),
    a3: audio('track-3.mp3', 3, 880),
    epub: await epub(),
    gutenberg: await gutenbergStyleEpub(),
    calibre: await calibreStyleEpub(),
    fxlOcr: await fxlOcrEpub(),
    reflowOcr: await reflowOcrEpub(),
    paged: await pagedEpub(),
    cover: await coverEpub(),
    many: await manyChaptersEpub(),
    prose: await proseEpub(),
    b1: taggedMp3('book-01.mp3', 4, 330, 'Pirmā daļa', true),
    b2: taggedMp3('book-02.mp3', 4, 440, 'Otrā daļa', false),
    m4b: taggedM4b('tagged.m4b'),
    chBoth: chapteredM4b('chapters-both.m4b', false),
    chQt: chapteredM4b('chapters-qt.m4b', true),
    b3: taggedMp3('book-03.mp3', 4, 550, 'Trešā daļa', false),
    long: audio('long-90.mp3', 90, 500),
    pdf: textPdf(),
    scanPdf: scanPdf(),
    bigPdf: bigPdf(),
  };
}

module.exports = { make, DIR };
