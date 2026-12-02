// Notes of one source (#/notes/<id>) – after makets/Notes.dc.html. Export to Obsidian is phase 4.
import { $, esc, fmtTime, toast, confirmSheet, icon } from '../ui.js';
import { sources, files as filesDB, annotations } from '../db.js';
import { routeFor } from './library.js';

function when(iso) {
  const d = new Date(iso), now = new Date();
  const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (diff === 0) return `šodien ${hm}`;
  if (diff === 1) return 'vakar';
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear() !== now.getFullYear() ? d.getFullYear() : ''}`;
}

export async function mount(el, route) {
  const src = await sources.get(route.id);
  if (!src) throw new Error('Avots nav atrasts');
  const files = src.kind === 'audiobook' ? await filesDB.bySource(src.id) : [];
  const start = i => files.slice(0, i).reduce((n, f) => n + (f.durationSec ?? 0), 0);
  const back = src.removedAt ? ['#/library', 'Bibliotēka'] : [routeFor(src), src.kind === 'audiobook' ? 'Atskaņotājs' : 'Lasītājs'];

  async function render() {
    const list = await annotations.bySource(src.id);
    const groups = [];
    for (const n of list) {
      const g = n.chapter || (src.kind === 'audiobook' ? files[n.pos?.file]?.title : '') || '';
      if (!groups.length || groups.at(-1).title !== g) groups.push({ title: g, items: [] });
      groups.at(-1).items.push(n);
    }
    const href = n => src.removedAt ? null : src.kind === 'audiobook' ? `${routeFor(src)}?at=${n.pos.file}:${n.pos.t.toFixed(2)}` : `${routeFor(src)}?at=${encodeURIComponent(n.pos)}`;
    const card = n => {
      const h = href(n);
      const head = src.kind === 'audiobook'
        ? `<span class="note-time">${icon.play}${fmtTime(start(n.pos.file) + n.pos.t)}</span>`
        : `<span class="note-quote">„${esc((n.quote || '').slice(0, 280))}”</span>`;
      return `<${h ? `a href="${h}"` : 'div'} class="note-card" data-id="${esc(n.id)}">
        <div class="note-head">${head}<span class="note-date">${when(n.createdAt)}</span></div>
        ${n.comment ? `<div class="note-text">${esc(n.comment)}</div>` : ''}
        ${n.tags?.length ? `<div class="note-tags">${n.tags.map(t => `<span>#${esc(t)}</span>`).join('')}</div>` : ''}
        <button type="button" class="note-del" data-del="${esc(n.id)}" aria-label="Dzēst piezīmi">✕</button>
      </${h ? 'a' : 'div'}>`;
    };
    el.innerHTML = `
      <div class="nav-row"><a class="back-link" href="${back[0]}">${icon.back}${back[1]}</a></div>
      <header class="page-head"><h1>Piezīmes · ${list.length}</h1><div class="page-sub">${esc(src.title)}${src.removedAt ? ' · izdzēsts no bibliotēkas' : ''}</div></header>
      <div class="notes-list">${list.length ? groups.map(g => `${g.title ? `<div class="section-title">${esc(g.title)}</div>` : ''}${g.items.map(card).join('')}`).join('')
        : `<p class="muted empty-notes">Vēl nav piezīmju. ${src.kind === 'audiobook' ? 'Atskaņotājā spied “Piezīme šajā vietā”.' : 'Lasītājā iezīmē tekstu un spied “Piezīme”.'}</p>`}</div>
      <p class="muted foot-note">Eksports uz Obsidian būs 4. fāzē.</p>`;
    for (const b of el.querySelectorAll('[data-del]')) b.onclick = async e => {
      e.preventDefault(); e.stopPropagation();
      const r = await confirmSheet({ title: 'Dzēst piezīmi?', confirm: 'Dzēst', danger: true });
      if (!r.ok) return;
      await annotations.remove(b.dataset.del);
      toast('Piezīme izdzēsta');
      render();
    };
  }
  await render();
}
