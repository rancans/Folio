// PDF → a foliate-js "book" (pre-paginated, one page per screen) rendered by pdf.js (vendor/pdfjs, 5.5.207).
// Based on foliate-js pdf.js (MIT, vendor/foliate-js/LICENSE), with these changes for Folio:
// - pdf.js comes from vendor/pdfjs (ES module import, worker from 'self': the CSP stays strict), with its cmaps,
//   standard fonts, wasm decoders and ICC profile so scans and non-embedded fonts render offline;
// - the file is read in slices (range transport, no auto-fetch): a 100+ MB PDF in OPFS is never read whole;
// - pages render lazily (foliate loads only the page on screen) and at most a few stay cached;
// - every page document has a highlight layer (#folio-hl) under the text layer: highlights are rectangles in
//   page fractions (0..1), so they do not depend on the zoom;
// - no annotation layer (links inside PDFs are not followed); the text layer is kept for selection.
import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';

const BASE = new URL('../vendor/pdfjs/', import.meta.url);
const at = p => new URL(p, BASE).href;
pdfjsLib.GlobalWorkerOptions.workerSrc = at('pdf.worker.min.mjs');
const DOC_OPTS = {
  cMapUrl: at('cmaps/'), cMapPacked: true, standardFontDataUrl: at('standard_fonts/'), wasmUrl: at('wasm/'), iccUrl: at('iccs/'),
  isEvalSupported: false, disableAutoFetch: true, disableStream: true,
};
export const PDFJS_VERSION = pdfjsLib.version;

let textCSS = null;
const loadCSS = async () => (textCSS ??= await (await fetch(at('text_layer.css'))).text());

/** open a File/Blob with pdf.js, reading only the byte ranges it asks for */
export async function openPDF(file) {
  const transport = new pdfjsLib.PDFDataRangeTransport(file.size, []);
  transport.requestDataRange = (begin, end) => {
    file.slice(begin, end).arrayBuffer().then(chunk => transport.onDataRange(begin, chunk), e => console.warn('pdf range', e));
  };
  return pdfjsLib.getDocument({ range: transport, length: file.size, ...DOC_OPTS }).promise;
}

const str = v => (typeof v === 'string' ? v.trim() : '') || '';

/** title, author, page count and a cover (page 1, ~480 px wide) for the library */
export async function readPdfMeta(file, coverWidth = 480) {
  const pdf = await openPDF(file);
  try {
    const { info, metadata } = (await pdf.getMetadata().catch(() => null)) ?? {};
    const title = str(metadata?.get?.('dc:title')) || str(info?.Title);
    const author = str(metadata?.get?.('dc:creator')) || str(info?.Author);
    let coverBlob = null;
    try {
      const page = await pdf.getPage(1);
      const vp1 = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: coverWidth / vp1.width });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width); canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      coverBlob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.82));
      canvas.width = canvas.height = 0;
    } catch (e) { console.warn('pdf cover', e); }
    return { title, author, pages: pdf.numPages, coverBlob };
  } finally { pdf.destroy(); }
}

const pageHTML = (w, h, css) => `<!DOCTYPE html><html lang="lv"><meta charset="utf-8">
<meta name="viewport" content="width=${w}, height=${h}">
<style>
html, body { margin: 0; padding: 0; background: #fff; }
:root { --user-unit: 1; --total-scale-factor: calc(var(--scale-factor) * var(--user-unit)); --scale-round-x: 1px; --scale-round-y: 1px; }
#canvas { position: absolute; left: 0; top: 0; }
#canvas canvas { display: block; }
#folio-hl { position: absolute; left: 0; top: 0; pointer-events: none; z-index: 0; mix-blend-mode: multiply; }
#folio-hl i { position: absolute; display: block; background: rgba(255, 204, 0, .45); border-radius: 2px; }
.textLayer { z-index: 1; }
.textLayer ::selection { background: rgba(0, 113, 227, .3); }
${css}
</style>
<div id="canvas"></div><div id="folio-hl"></div><div class="textLayer"></div>`;

async function render(page, doc, zoom) {
  const token = (doc.folioRenderToken = (doc.folioRenderToken ?? 0) + 1);
  const dpr = devicePixelRatio || 1;
  // a canvas has a size limit (iOS: ~16 M pixels); keep the backing store under it
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(zoom * dpr, Math.sqrt(16e6 / (base.width * base.height)));
  const root = doc.documentElement;
  root.style.transform = `scale(${zoom / scale})`;
  root.style.transformOrigin = 'top left';
  root.style.setProperty('--scale-factor', scale);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas'); // fonts are loaded into the main document: draw there
  canvas.width = Math.floor(viewport.width); canvas.height = Math.floor(viewport.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  if (token !== doc.folioRenderToken) return; // a newer zoom won
  doc.querySelector('#canvas').replaceChildren(doc.adoptNode(canvas));
  const hl = doc.getElementById('folio-hl');
  Object.assign(hl.style, { width: `${viewport.width}px`, height: `${viewport.height}px` });
  const container = doc.querySelector('.textLayer');
  container.replaceChildren();
  const textLayer = new pdfjsLib.TextLayer({ textContentSource: await page.streamTextContent(), container, viewport });
  await textLayer.render();
  if (token !== doc.folioRenderToken) return;
  // pdf.js measures text with hidden canvases in the main document; keep them out of the layout
  for (const c of document.querySelectorAll('.hiddenCanvasElement')) Object.assign(c.style, { position: 'absolute', width: '0', height: '0', display: 'none' });
  const end = doc.createElement('div'); end.className = 'endOfContent'; container.append(end);
  doc.body.dataset.text = container.textContent.trim() ? '1' : '0';
  doc.folioRendered?.();
}

const tocItem = item => ({ label: item.title, href: JSON.stringify(item.dest), subitems: item.items?.length ? item.items.map(tocItem) : null });

/** a foliate-js book for view.open(book) */
export async function makePDF(file) {
  const pdf = await openPDF(file);
  const css = await loadCSS();
  const book = { rendition: { layout: 'pre-paginated', spread: 'none' }, dir: 'ltr', pdf };
  const { info, metadata } = (await pdf.getMetadata().catch(() => null)) ?? {};
  book.metadata = { title: str(metadata?.get?.('dc:title')) || str(info?.Title), author: str(metadata?.get?.('dc:creator')) || str(info?.Author) };
  book.toc = ((await pdf.getOutline().catch(() => null)) ?? []).map(tocItem);
  // foliate loads the page on screen (and keeps its blob URL): keep only a few recent pages
  const cache = new Map(), urls = new Map(), KEEP = 6;
  const load = async i => {
    if (cache.has(i)) { const v = cache.get(i); cache.delete(i); cache.set(i, v); return v; }
    const page = await pdf.getPage(i + 1);
    const vp = page.getViewport({ scale: 1 });
    const src = URL.createObjectURL(new Blob([pageHTML(vp.width, vp.height, css)], { type: 'text/html' }));
    const v = { src, onZoom: ({ doc, scale }) => render(page, doc, scale).catch(e => console.warn('pdf render', i + 1, e)) };
    cache.set(i, v); urls.set(i, src);
    while (cache.size > KEEP) { const [k] = cache.keys(); cache.delete(k); URL.revokeObjectURL(urls.get(k)); urls.delete(k); pdf.getPage(k + 1).then(p => p.cleanup()).catch(() => {}); }
    return v;
  };
  book.sections = Array.from({ length: pdf.numPages }, (_, i) => ({ id: i, load: () => load(i), size: 1000 }));
  book.isExternal = uri => /^\w+:/i.test(uri);
  const destIndex = async href => {
    const parsed = JSON.parse(href);
    const dest = typeof parsed === 'string' ? await pdf.getDestination(parsed) : parsed;
    if (!dest) return 0;
    return typeof dest[0] === 'number' ? dest[0] : pdf.getPageIndex(dest[0]);
  };
  book.resolveHref = async href => ({ index: await destIndex(href) });
  book.splitTOCHref = async href => { try { return [await destIndex(href), null]; } catch { return [null, null]; } };
  book.getTOCFragment = doc => doc.documentElement;
  book.destroy = () => { for (const u of urls.values()) URL.revokeObjectURL(u); pdf.destroy(); };
  /** does page i (0-based) have selectable text? (scans do not) */
  book.hasText = async i => { try { const t = await (await pdf.getPage(i + 1)).getTextContent(); return t.items.some(x => x.str?.trim()); } catch { return false; } };
  return book;
}
