// foliate-js engine adapter (vendor/foliate-js, MIT), for EPUBs and – with opts.pdf and a book from
// pdf-book.js – PDFs (foliate's fixed-layout renderer, one page per screen, zoom fit-page / fit-width).
import '../vendor/foliate-js/view.js';
import { Overlayer } from '../vendor/foliate-js/overlayer.js';
import { TOCProgress } from '../vendor/foliate-js/progress.js';
import { attachGestures } from './gestures.js';

// Reader themes: page background, text and link colours. 'light' keeps the book's own colours.
export const THEMES = {
  light: { bg: '#FFFFFF', text: '#1C1C1E', link: '#0066D6', scheme: 'light' },
  sepia: { bg: '#FBF6EC', text: '#2B2118', link: '#8A5300', scheme: 'light' },
  dark:  { bg: '#000000', text: '#DCDCE0', link: '#64A8FF', scheme: 'dark' },
};
export const LINE_HEIGHTS = [1.25, 1.4, 1.7];   // "Aa" sheet steps (middle = the 0.1.0 default)
export const MARGINS = ['4%', '7%', '11%'];      // foliate `gap` (side margins); middle = upstream default

// Based on getCSS() in foliate-js reader.js (the upstream example), plus font size, line height, theme and
// text-size-adjust. Sepia/dark force the text colour (books often hard-code black) and drop backgrounds
// of text blocks; images keep theirs.
const css = ({ font = 100, lh = 1.4, theme = 'light' } = {}) => {
  const t = THEMES[theme] ?? THEMES.light;
  const force = theme !== 'light';
  return `
  @namespace epub "http://www.idpf.org/2007/ops";
  html {
    color-scheme: ${t.scheme};
    background: ${t.bg} !important;
    ${force ? `color: ${t.text} !important;` : ''}
    /* iOS text autosizing must not inflate text in the (very wide) paginated iframe */
    -webkit-text-size-adjust: none !important;
    text-size-adjust: none !important;
  }
  body { font-size: ${font}% !important; background: transparent !important; ${force ? `color: ${t.text} !important;` : ''} }
  ${force ? `
  body *:not(img):not(svg):not(video):not(image) { color: inherit !important; background-color: transparent !important; border-color: color-mix(in srgb, ${t.text} 30%, transparent) !important; }
  a:link, a:visited, a:link *, a:visited * { color: ${t.link} !important; }` : ''}
  p, li, blockquote, dd {
    line-height: ${lh} !important;
    text-align: start;
    -webkit-hyphens: auto;
    hyphens: auto;
    -webkit-hyphenate-limit-before: 3;
    -webkit-hyphenate-limit-after: 2;
    -webkit-hyphenate-limit-lines: 2;
    hanging-punctuation: allow-end last;
    widows: 2;
  }
  [align="left"] { text-align: left; }
  [align="right"] { text-align: right; }
  [align="center"] { text-align: center; }
  [align="justify"] { text-align: justify; }
  pre { white-space: pre-wrap !important; }
  aside[epub|type~="endnote"], aside[epub|type~="footnote"], aside[epub|type~="note"], aside[epub|type~="rearnote"] { display: none; }
`;
};

// Internet Archive abbyy2epub books contain a full-page scan (<img alt="Picture #N">) followed by the OCR text
// of the same page. Optional: hide images that look like such page scans.
const SCAN_ALT = /^Picture #\d+$/;
const isPageScan = img => SCAN_ALT.test(img.getAttribute('alt') || '') && img.naturalWidth > 300
  && img.naturalHeight / img.naturalWidth > 1.3;
function applyHideScans(doc, on) {
  for (const img of doc.querySelectorAll('img')) {
    const apply = () => {
      if (on && isPageScan(img)) { img.style.setProperty('display', 'none', 'important'); img.dataset.folioScan = ''; }
      else if (!on && 'folioScan' in img.dataset) { img.style.removeProperty('display'); delete img.dataset.folioScan; }
    };
    if (img.complete && img.naturalWidth) apply();
    else img.addEventListener('load', apply, { once: true });
  }
}

const label = x => !x ? '' : typeof x === 'string' ? x : Object.values(x)[0] ?? '';
const flatHrefs = it => [it.href, ...(it.subitems ?? []).flatMap(flatHrefs)].filter(Boolean);

/** draw PDF highlight rectangles [[x, y, w, h], …] (page fractions) into a page document (pdf-book.js layer) */
function drawHighlights(doc, rectsList) {
  const layer = doc?.getElementById?.('folio-hl'); if (!layer) return;
  layer.replaceChildren(...rectsList.flat().map(([x, y, w, h]) => {
    const i = doc.createElement('i');
    Object.assign(i.style, { left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` });
    return i;
  }));
}

/** a note position as a string key: CFI for EPUBs, "pdf:<page>:<rects>" for PDF highlights */
export const posKey = pos => (typeof pos === 'string' ? pos : JSON.stringify(pos));
const round4 = x => Math.round(x * 1e4) / 1e4;

export async function open(container, file, opts) {
  const isPdf = !!opts.pdf;
  const view = document.createElement('foliate-view');
  container.append(view);
  await view.open(file);
  const { book } = view;
  opts.onBook?.(book);
  const r = view.renderer;
  if (isPdf) r.setAttribute('zoom', opts.zoom || 'fit-page');
  // upstream defaults for margin (48px), gap (7%), max-inline-size (720px), max-column-count (2; 1 in portrait)
  // fixed-layout books get foliate-fxl, which has neither flow nor setStyles
  if (!view.isFixedLayout) r.setAttribute('flow', 'paginated');
  let look = { font: opts.font || 100, lh: opts.lineHeight ?? LINE_HEIGHTS[1], theme: opts.theme || 'light' };
  const applyTheme = () => { const t = THEMES[look.theme] ?? THEMES.light; view.style.background = t.bg; view.style.colorScheme = t.scheme; };
  applyTheme();
  if (opts.margin) r.setAttribute('gap', opts.margin);
  r.setStyles?.(css(look));

  const highlights = new Set(isPdf ? [] : opts.highlights?.() ?? []);
  // PDF highlights: {page, rects} per note, drawn into the page document's own layer
  const pdfMarks = new Map(isPdf ? (opts.highlights?.() ?? []).filter(p => p?.rects?.length).map(p => [posKey(p), p]) : []);
  const pdfDocs = new Map(); // page index → its document while on screen
  const redrawPdf = () => { for (const [i, doc] of pdfDocs) drawHighlights(doc, [...pdfMarks.values()].filter(p => p.page === i + 1).map(p => p.rects)); };
  const indexOf = cfi => { try { return view.resolveCFI(cfi).index; } catch { return -1; } };

  // yellow marker; in the dark theme a darker yellow at higher opacity reads better on black
  view.addEventListener('draw-annotation', e => e.detail.draw(Overlayer.highlight, { color: look.theme === 'dark' ? '#B38F00' : '#FFCC00' }));
  view.addEventListener('create-overlay', e => {
    for (const cfi of highlights) if (indexOf(cfi) === e.detail.index) view.addAnnotation({ value: cfi });
  });
  // foliate's pageItem is the last page break up to the END of the screen; the reader also wants the print page
  // the screen starts on, so the status can say "lpp. 26–27" when a page break is on screen.
  let startPages = null;
  if (book.pageList?.length && book.splitTOCHref && book.getTOCFragment) {
    startPages = new TOCProgress();
    await startPages.init({ toc: book.pageList, ids: book.sections.map(s => s.id),
      splitHref: book.splitTOCHref.bind(book), getFragment: book.getTOCFragment.bind(book) });
  }
  // page = last break at or before the screen's start; if the section's first break comes later but is on this
  // screen (it usually follows the chapter heading), that one; otherwise the page carried over from before.
  const pageAtStart = ({ range, section, pageItem }) => {
    if (!startPages || !range || section?.current == null) return pageItem;
    try {
      const obj = startPages.map.get(startPages.ids[section.current]);
      if (!obj?.items) return obj?.prev ?? pageItem;
      const doc = range.startContainer.getRootNode();
      const r0 = range.cloneRange(); r0.collapse(true);
      let last = null, firstOnScreen = null;
      for (const { fragment, item } of obj.items) {
        const el = startPages.getFragment(doc, fragment);
        if (!el) continue;
        if (r0.comparePoint(el, 0) <= 0) last = item;
        else { if (range.comparePoint(el, 0) === 0) firstOnScreen = item; break; }
      }
      return last ?? firstOnScreen ?? obj.prev ?? pageItem;
    } catch { return pageItem; }
  };
  // "N. nodaļa · X lpp. līdz beigām": N = top-level TOC entry; X from print page numbers when the book has a
  // page list (first page of the next chapter − 1), else screens left in the current section.
  const sectionOf = href => { try { const [id] = book.splitTOCHref(href); const i = book.sections.findIndex(s => s.id === id); return i; } catch { return -1; } };
  const isNum = l => /^\d+$/.test(String(l ?? '').trim());
  const top = (book.toc ?? []).map((it, i) => ({ i, href: it.href, section: sectionOf(it.href), hrefs: new Set(flatHrefs(it)) }));
  const numPrint = (book.pageList ?? []).filter(p => isNum(p.label)).map(p => ({ n: +p.label, section: sectionOf(p.href) }));
  function chapterOf(tocItem, sectionIndex) {
    if (tocItem) { const t = top.find(t => t.hrefs.has(tocItem.href)); if (t) return t; }
    let best = null;
    for (const t of top) if (t.section >= 0 && t.section <= sectionIndex) best = t;
    return best;
  }
  function pagesLeft(ch, pageEnd, sectionIndex) {
    if (numPrint.length && isNum(pageEnd)) {
      const next = ch ? top.slice(ch.i + 1).find(t => t.section > (ch.section ?? -1)) : null;
      const nextSection = next ? next.section : Infinity;
      const after = numPrint.filter(p => p.section >= nextSection && p.section >= 0);
      const end = after.length ? Math.min(...after.map(p => p.n)) - 1 : Math.max(...numPrint.map(p => p.n));
      return { left: Math.max(0, end - +pageEnd), kind: 'print' };
    }
    if (view.isFixedLayout || !r.pages) return { left: null, kind: null };
    return { left: Math.max(0, (r.pages - 2) - r.page), kind: 'screen' };
  }
  const numPages = book.sections.length;
  view.addEventListener('relocate', e => {
    if (isPdf) {
      const { cfi, tocItem, section } = e.detail;
      const index = section?.current ?? 0, page = index + 1;
      opts.onRelocate({ cfi, index, fraction: numPages ? page / numPages : 0, chapter: tocItem?.label?.trim() ?? '', tocHref: tocItem?.href ?? null,
        page: String(page), pageEnd: String(page), chapterNo: null, chapters: 0, pagesLeft: numPages - page, pagesKind: 'pdf' });
      return;
    }
    const { cfi, fraction, tocItem, section } = e.detail;
    const first = pageAtStart(e.detail)?.label?.trim() ?? null, last = e.detail.pageItem?.label?.trim() ?? first;
    const ch = chapterOf(tocItem, section?.current ?? -1);
    const { left, kind } = pagesLeft(ch, last, section?.current ?? -1);
    opts.onRelocate({ cfi, fraction, chapter: tocItem?.label?.trim() ?? '', tocHref: tocItem?.href ?? null, page: first, pageEnd: last,
      chapterNo: ch ? ch.i + 1 : null, chapters: top.length, pagesLeft: left, pagesKind: kind });
  });

  const frameOffset = doc => {
    const fe = doc.defaultView?.frameElement;
    const b = fe ? fe.getBoundingClientRect() : view.getBoundingClientRect();
    return { x: b.left, y: b.top };
  };

  let hideScans = !!opts.hideScans;
  view.addEventListener('load', e => {
    const { doc, index } = e.detail;
    if (isPdf) {
      for (const [i, d] of pdfDocs) if (!d.defaultView) pdfDocs.delete(i);
      pdfDocs.set(index, doc); redrawPdf();
    }
    if (hideScans && !isPdf) applyHideScans(doc, true);
    let t;
    doc.addEventListener('selectionchange', () => {
      clearTimeout(t);
      t = setTimeout(() => {
        const s = doc.getSelection();
        if (!s || s.isCollapsed || !s.rangeCount) { opts.onSelection(null); return; }
        const range = s.getRangeAt(0);
        const b = range.getBoundingClientRect();
        const o = frameOffset(doc);
        let chapter = '';
        try { chapter = view.getProgressOf(index, range).tocItem?.label ?? ''; } catch {}
        let pos;
        if (isPdf) {
          // rectangles in page fractions (the iframe is exactly the page), merged per line
          const W = doc.defaultView.innerWidth, H = doc.defaultView.innerHeight;
          const rects = [...range.getClientRects()].filter(q => q.width > 0.5 && q.height > 0.5)
            .map(q => [round4(q.left / W), round4(q.top / H), round4(q.width / W), round4(q.height / H)]);
          pos = { page: index + 1, rects };
        } else pos = view.getCFI(index, range);
        opts.onSelection({
          cfi: pos,
          quote: s.toString().replace(/\s+/g, ' ').trim(),
          chapter,
          rect: { left: b.left + o.x, top: b.top + o.y, bottom: b.bottom + o.y, width: b.width },
        });
      }, 150);
    });
    // tap edges; no reliance on `click` (iOS). Swipes are handled by foliate's paginator itself.
    // The tap is handled two frames later: foliate's own touchend handler snaps the page in a
    // requestAnimationFrame callback, and a turn started before that snap was undone by it after a swipe.
    // A tap on a highlight opens its note instead of turning the page (foliate's own 'show-annotation' relies on
    // `click`, which iOS does not send for such taps).
    const later = (x, local) => {
      let value;
      if (isPdf && local) {
        const fx = local.x / doc.defaultView.innerWidth, fy = local.y / doc.defaultView.innerHeight;
        value = [...pdfMarks.entries()].find(([, p]) => p.page === index + 1 && p.rects.some(([rx, ry, rw, rh]) => fx >= rx && fx <= rx + rw && fy >= ry && fy <= ry + rh))?.[0];
      } else {
        const ov = r.getContents?.().find(c => c.doc === doc)?.overlayer;
        [value] = local && ov ? ov.hitTest(local) : [];
      }
      if (value && opts.onAnnotation) { opts.onAnnotation(value); return; }
      requestAnimationFrame(() => requestAnimationFrame(() => opts.onTap(x)));
    };
    // PDF pages do not swipe by themselves (foliate's fixed layout has no swipe): a horizontal swipe turns the page
    attachGestures(doc, { getOffsetX: () => frameOffset(doc).x, getSelection: () => doc.getSelection(), onTap: later,
      onSwipe: isPdf ? dir => { opts.onUserAct?.(); turn(dir === 'next' ? 1 : -1); } : undefined });
    doc.addEventListener('keydown', opts.onKey);
    doc.addEventListener('touchend', () => opts.onUserAct?.(), { passive: true }); // swipes are turned by foliate itself
  });

  await view.init({ lastLocation: isPdf ? (opts.lastPage ? Math.min(numPages, Math.max(1, opts.lastPage)) - 1 : 0) : opts.lastCfi || null });

  // Page turns. foliate's paginator is locked while it turns a page (~100 ms) and while it loads the next
  // section (seconds for a big, image-heavy chapter); a turn requested meanwhile is silently dropped. So:
  // a turn asked for during a short page turn is queued (one, the latest direction) and runs when foliate is
  // idle; during a chapter load it is dropped (running it afterwards would skip the chapter's first page) and
  // the reader shows "Ielādē…" (onBusy) so the tap does not look ignored.
  let pending = null, pendingSince = 0, queued = 0;
  function turn(dir) {
    if (pending) {
      if (performance.now() - pendingSince < 250) queued = dir;
      return pending;
    }
    pendingSince = performance.now();
    const p = pending = Promise.resolve(dir > 0 ? view.next() : view.prev()).catch(e => console.warn('turn', e)).finally(() => {
      pending = null;
      opts.onBusy?.(false);
      if (queued) { const d = queued; queued = 0; turn(d); }
    });
    setTimeout(() => { if (pending === p) opts.onBusy?.(true); }, 300);
    return p;
  }

  return {
    title: label(book.metadata?.title),
    view,
    isPdf,
    pageCount: isPdf ? numPages : null,
    /** PDF: fit-page | fit-width */
    setZoom: z => r.setAttribute('zoom', z),
    /** PDF: does page n (1-based) have selectable text? */
    pageHasText: n => book.hasText?.(n - 1) ?? Promise.resolve(true),
    next: () => turn(1),
    prev: () => turn(-1),
    /** true while a page turn / chapter load is in progress (foliate ignores navigation meanwhile) */
    get busy() { return !!pending; },
    whenIdle: () => pending ?? Promise.resolve(),
    goTo: target => view.goTo(target),      // CFI or href
    goToFraction: f => view.goToFraction(f),
    toc: book.toc ?? [],                    // [{label, href, subitems}]
    pageList: book.pageList ?? [],          // [{label, href}] – print page numbers, when the book has them
    setFontSize: pct => { look.font = pct; r.setStyles?.(css(look)); },
    setLineHeight: lh => { look.lh = lh; r.setStyles?.(css(look)); },
    setTheme(theme) {
      look.theme = theme; applyTheme(); r.setStyles?.(css(look));
      // redraw highlights in the theme's colour
      for (const { index } of r.getContents?.() ?? []) for (const cfi of highlights) if (indexOf(cfi) === index) view.addAnnotation({ value: cfi });
    },
    setMargin(gap) { r.setAttribute?.('gap', gap); r.render?.(); },
    /** current screen within the section (tests) */
    get screen() { return { page: r.page, pages: r.pages }; },
    async addHighlight(pos) {
      if (isPdf) { if (pos?.rects?.length) { pdfMarks.set(posKey(pos), pos); redrawPdf(); } return; }
      highlights.add(pos); await view.addAnnotation({ value: pos });
    },
    async removeHighlight(pos) {
      if (isPdf) { pdfMarks.delete(posKey(pos)); redrawPdf(); return; }
      highlights.delete(pos); await view.deleteAnnotation({ value: pos });
    },
    clearSelection: () => { if (isPdf) for (const d of pdfDocs.values()) d.getSelection?.()?.removeAllRanges(); else view.deselect(); },
    setHideScans(on) {
      hideScans = on;
      for (const { doc } of r.getContents?.() ?? []) if (doc) applyHideScans(doc, on);
    },
  };
}
