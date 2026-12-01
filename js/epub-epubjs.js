import { attachGestures } from './gestures.js';

// epub.js engine adapter (vendor/epubjs 0.3.93 BSD-2 + vendor/jszip 3.10.2 MIT).
// epub.js is a UMD bundle that captures window.JSZip at load time, so JSZip must load first.
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = new URL(src, import.meta.url).href;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Neizdevās ielādēt ' + src));
    document.head.append(s);
  });
}

export async function open(container, file, opts) {
  if (!window.JSZip) await loadScript('../vendor/jszip/jszip.min.js');
  if (!window.ePub) await loadScript('../vendor/epubjs/epub.min.js');

  const book = window.ePub(await file.arrayBuffer());
  await book.ready;
  const rendition = book.renderTo(container, {
    width: '100%', height: '100%', flow: 'paginated', spread: 'auto', minSpreadWidth: 900,
    // Default sandbox is "allow-same-origin" only. Without allow-scripts WebKit does not run our event
    // listeners inside the iframe (WebKit bug 218086, the reason foliate-js sets allow-scripts too),
    // and Chromium does not deliver touch events into it either – so taps/swipes never reached us.
    // Book scripts are still blocked: the srcdoc iframe inherits the page's CSP (script-src 'self').
    allowScriptedContent: true,
  });
  // Light book theme in both app themes. (0.0.1/0.0.2 forced white text in dark mode while the iframe stayed
  // white – white text on a white page, which looked like an empty book.)
  rendition.themes.default({
    html: { 'color-scheme': 'light', background: '#FFFFFF' },
    body: { color: '#000000', 'line-height': '1.45', padding: '0 8px !important' },
    '::selection': { background: 'rgba(0,122,255,.3)' },
  });
  rendition.themes.fontSize((opts.font || 100) + '%');

  // href -> TOC label
  const toc = [];
  const flat = items => { for (const it of items || []) { toc.push(it); flat(it.subitems); } };
  flat(book.navigation?.toc);
  const chapterFor = href => {
    if (!href) return '';
    const base = href.split('#')[0];
    const hit = toc.find(t => t.href.split('#')[0].endsWith(base) || base.endsWith(t.href.split('#')[0]));
    return hit?.label?.trim() ?? '';
  };

  const frameOffset = win => {
    const fe = win?.frameElement;
    const b = fe ? fe.getBoundingClientRect() : container.getBoundingClientRect();
    return { x: b.left, y: b.top };
  };

  rendition.hooks.content.register(contents => {
    const doc = contents.document, win = contents.window;
    const href = book.spine.get(contents.sectionIndex)?.href || '';
    let t;
    doc.addEventListener('selectionchange', () => {
      clearTimeout(t);
      t = setTimeout(() => {
        const s = win.getSelection();
        if (!s || s.isCollapsed || !s.rangeCount) { opts.onSelection(null); return; }
        const range = s.getRangeAt(0);
        const b = range.getBoundingClientRect();
        const o = frameOffset(win);
        opts.onSelection({
          cfi: contents.cfiFromRange(range),
          quote: s.toString().replace(/\s+/g, ' ').trim(),
          chapter: chapterFor(href),
          rect: { left: b.left + o.x, top: b.top + o.y, bottom: b.bottom + o.y, width: b.width },
        });
      }, 150);
    });
    // tap edges + horizontal swipe (epub.js has no swipe of its own); no reliance on `click` (iOS)
    attachGestures(doc, { getOffsetX: () => frameOffset(win).x, getSelection: () => win.getSelection(), onTap: opts.onTap, onSwipe: opts.onSwipe });
    doc.addEventListener('keydown', opts.onKey);
  });

  rendition.on('relocated', loc => {
    const fraction = book.locations?.length?.() ? loc.start.percentage : null;
    opts.onRelocate({ cfi: loc.start.cfi, chapter: chapterFor(loc.start.href), fraction });
  });

  const hlStyle = { fill: '#FFD60A', 'fill-opacity': '0.4', 'mix-blend-mode': 'multiply' };
  const addHighlight = cfi => { rendition.annotations.highlight(cfi, {}, () => {}, 'folio-hl', hlStyle); };

  try { await rendition.display(opts.lastCfi || undefined); }
  catch (e) { console.warn('display(lastCfi) failed, opening start', e); await rendition.display(); }

  // epub.js only listens to window resize; the reader box can also change when the toolbar wraps
  let rt, lastSize = `${container.clientWidth}x${container.clientHeight}`;
  new ResizeObserver(() => {
    clearTimeout(rt);
    rt = setTimeout(() => {
      const size = `${container.clientWidth}x${container.clientHeight}`;
      if (size !== lastSize && container.clientWidth && container.clientHeight) { lastSize = size; rendition.resize(); }
    }, 150);
  }).observe(container);

  const meta = await book.loaded.metadata;
  return {
    title: meta?.title || '',
    book, rendition,
    next: () => rendition.next(),
    prev: () => rendition.prev(),
    goTo: cfi => rendition.display(cfi),
    setFontSize: pct => rendition.themes.fontSize(pct + '%'),
    addHighlight,
    removeHighlight: cfi => rendition.annotations.remove(cfi, 'highlight'),
    clearSelection: () => rendition.getContents().forEach(c => c.window.getSelection().removeAllRanges()),
  };
}
