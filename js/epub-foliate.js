// foliate-js engine adapter (vendor/foliate-js, MIT).
import '../vendor/foliate-js/view.js';
import { Overlayer } from '../vendor/foliate-js/overlayer.js';

const css = pct => `
  html { color-scheme: light dark; }
  body { font-size: ${pct}% !important; }
  p, li, blockquote, dd { line-height: 1.45; -webkit-hyphens: auto; hyphens: auto; }
`;

const label = x => !x ? '' : typeof x === 'string' ? x : Object.values(x)[0] ?? '';

export async function open(container, file, opts) {
  const view = document.createElement('foliate-view');
  container.append(view);
  await view.open(file);
  const { book } = view;
  const r = view.renderer;
  r.setAttribute('flow', 'paginated');
  r.setAttribute('margin', '32px');
  r.setAttribute('gap', '6%');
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
    doc.addEventListener('click', ev => {
      if (!doc.getSelection()?.isCollapsed) return;
      opts.onTap(ev.clientX + frameOffset(doc).x);
    });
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
