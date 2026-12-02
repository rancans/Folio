// foliate-js engine adapter (vendor/foliate-js, MIT).
import '../vendor/foliate-js/view.js';
import { Overlayer } from '../vendor/foliate-js/overlayer.js';
import { TOCProgress } from '../vendor/foliate-js/progress.js';
import { attachGestures } from './gestures.js';

// Based on getCSS() in foliate-js reader.js (the upstream example), plus font size and text-size-adjust.
const css = pct => `
  @namespace epub "http://www.idpf.org/2007/ops";
  html {
    /* light book theme in both app themes; the reader box behind it is white too (no flashing) */
    color-scheme: light;
    /* iOS text autosizing must not inflate text in the (very wide) paginated iframe */
    -webkit-text-size-adjust: none !important;
    text-size-adjust: none !important;
  }
  body { font-size: ${pct}% !important; }
  p, li, blockquote, dd {
    line-height: 1.4;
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

export async function open(container, file, opts) {
  const view = document.createElement('foliate-view');
  container.append(view);
  await view.open(file);
  const { book } = view;
  opts.onBook?.(book);
  const r = view.renderer;
  // upstream defaults for margin (48px), gap (7%), max-inline-size (720px), max-column-count (2; 1 in portrait)
  // fixed-layout books get foliate-fxl, which has neither flow nor setStyles
  if (!view.isFixedLayout) r.setAttribute('flow', 'paginated');
  r.setStyles?.(css(opts.font || 100));

  const highlights = new Set(opts.highlights?.() ?? []);
  const indexOf = cfi => { try { return view.resolveCFI(cfi).index; } catch { return -1; } };

  view.addEventListener('draw-annotation', e => e.detail.draw(Overlayer.highlight, { color: '#FFD60A' }));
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
  view.addEventListener('relocate', e => {
    const { cfi, fraction, tocItem } = e.detail;
    const first = pageAtStart(e.detail)?.label?.trim() ?? null, last = e.detail.pageItem?.label?.trim() ?? first;
    opts.onRelocate({ cfi, fraction, chapter: tocItem?.label?.trim() ?? '', tocHref: tocItem?.href ?? null, page: first, pageEnd: last });
  });

  const frameOffset = doc => {
    const fe = doc.defaultView?.frameElement;
    const b = fe ? fe.getBoundingClientRect() : view.getBoundingClientRect();
    return { x: b.left, y: b.top };
  };

  let hideScans = !!opts.hideScans;
  view.addEventListener('load', e => {
    const { doc, index } = e.detail;
    if (hideScans) applyHideScans(doc, true);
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
        opts.onSelection({
          cfi: view.getCFI(index, range),
          quote: s.toString().replace(/\s+/g, ' ').trim(),
          chapter,
          rect: { left: b.left + o.x, top: b.top + o.y, bottom: b.bottom + o.y, width: b.width },
        });
      }, 150);
    });
    // tap edges; no reliance on `click` (iOS). Swipes are handled by foliate's paginator itself.
    // The tap is handled two frames later: foliate's own touchend handler snaps the page in a
    // requestAnimationFrame callback, and a turn started before that snap was undone by it after a swipe.
    const later = x => requestAnimationFrame(() => requestAnimationFrame(() => opts.onTap(x)));
    attachGestures(doc, { getOffsetX: () => frameOffset(doc).x, getSelection: () => doc.getSelection(), onTap: later });
    doc.addEventListener('keydown', opts.onKey);
    doc.addEventListener('touchend', () => opts.onUserAct?.(), { passive: true }); // swipes are turned by foliate itself
  });

  await view.init({ lastLocation: opts.lastCfi || null });

  return {
    title: label(book.metadata?.title),
    view,
    next: () => view.next(),
    prev: () => view.prev(),
    goTo: target => view.goTo(target),      // CFI or href
    goToFraction: f => view.goToFraction(f),
    toc: book.toc ?? [],                    // [{label, href, subitems}]
    pageList: book.pageList ?? [],          // [{label, href}] – print page numbers, when the book has them
    setFontSize: pct => r.setStyles?.(css(pct)),
    async addHighlight(cfi) { highlights.add(cfi); await view.addAnnotation({ value: cfi }); },
    async removeHighlight(cfi) { highlights.delete(cfi); await view.deleteAnnotation({ value: cfi }); },
    clearSelection: () => view.deselect(),
    setHideScans(on) {
      hideScans = on;
      for (const { doc } of r.getContents?.() ?? []) if (doc) applyHideScans(doc, on);
    },
  };
}
