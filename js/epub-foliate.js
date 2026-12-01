// foliate-js engine adapter (vendor/foliate-js, MIT).
import '../vendor/foliate-js/view.js';
import { Overlayer } from '../vendor/foliate-js/overlayer.js';
import { attachGestures } from './gestures.js';

// Based on getCSS() in foliate-js reader.js (the upstream example), plus font size and text-size-adjust.
const css = pct => `
  @namespace epub "http://www.idpf.org/2007/ops";
  html {
    color-scheme: light dark;
    /* iOS text autosizing must not inflate text in the (very wide) paginated iframe */
    -webkit-text-size-adjust: none !important;
    text-size-adjust: none !important;
  }
  @media (prefers-color-scheme: dark) { a:link { color: lightblue; } }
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

const label = x => !x ? '' : typeof x === 'string' ? x : Object.values(x)[0] ?? '';

export async function open(container, file, opts) {
  const view = document.createElement('foliate-view');
  container.append(view);
  await view.open(file);
  const { book } = view;
  const r = view.renderer;
  // upstream defaults for margin (48px), gap (7%), max-inline-size (720px), max-column-count (2; 1 in portrait)
  r.setAttribute('flow', 'paginated');
  r.setStyles(css(opts.font || 100));

  const highlights = new Set(opts.highlights?.() ?? []);
  const indexOf = cfi => { try { return view.resolveCFI(cfi).index; } catch { return -1; } };

  view.addEventListener('draw-annotation', e => e.detail.draw(Overlayer.highlight, { color: '#FFD60A' }));
  view.addEventListener('create-overlay', e => {
    for (const cfi of highlights) if (indexOf(cfi) === e.detail.index) view.addAnnotation({ value: cfi });
  });
  view.addEventListener('relocate', e => {
    const { cfi, fraction, tocItem } = e.detail;
    opts.onRelocate({ cfi, fraction, chapter: tocItem?.label ?? '' });
  });

  const frameOffset = doc => {
    const fe = doc.defaultView?.frameElement;
    const b = fe ? fe.getBoundingClientRect() : view.getBoundingClientRect();
    return { x: b.left, y: b.top };
  };

  view.addEventListener('load', e => {
    const { doc, index } = e.detail;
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
    attachGestures(doc, { getOffsetX: () => frameOffset(doc).x, getSelection: () => doc.getSelection(), onTap: opts.onTap });
    doc.addEventListener('keydown', opts.onKey);
  });

  await view.init({ lastLocation: opts.lastCfi || null });

  return {
    title: label(book.metadata?.title),
    view,
    next: () => view.next(),
    prev: () => view.prev(),
    goTo: cfi => view.goTo(cfi),
    setFontSize: pct => r.setStyles(css(pct)),
    async addHighlight(cfi) { highlights.add(cfi); await view.addAnnotation({ value: cfi }); },
    async removeHighlight(cfi) { highlights.delete(cfi); await view.deleteAnnotation({ value: cfi }); },
    clearSelection: () => view.deselect(),
  };
}
