// App shell: hash router, service worker + update notice, mini player.
// Routes:  #/library   #/book/<id>[?at=<cfi>|?page=<n>]   #/audio/<id>[?at=<file>:<sec>]   #/notes/<id>   #/settings
//          (+ &l=<place label>&s=<title> on exported links, &draft=<key> to reopen an unfinished note)
import { $, esc, describeError, fmtTime } from './ui.js';
import { engine } from './audio-engine.js';
import * as mini from './screens/mini-player.js';
import { settings } from './db.js';
import { initTheme } from './theme.js';

const routes = {
  library: () => import('./screens/library.js'),
  book: () => import('./screens/reader.js'),
  audio: () => import('./screens/player.js'),
  notes: () => import('./screens/notes.js'),
  settings: () => import('./screens/settings.js'),
};
// screens where the floating mini player is shown (when an audiobook is loaded)
const MINI = new Set(['library', 'notes', 'settings']);

export function parseHash(hash = location.hash) {
  const [path, qs = ''] = hash.replace(/^#\/?/, '').split('?');
  const [name, ...rest] = path.split('/');
  return { name: routes[name] ? name : 'library', id: rest.length ? decodeURIComponent(rest.join('/')) : null, query: new URLSearchParams(qs) };
}
export const go = hash => { if (location.hash === hash) render(); else location.hash = hash; };

let current = null, seq = 0;
const view = $('#view');
async function render() {
  const my = ++seq;
  document.body.dataset.ready = ''; // synchronously, so nothing sees the previous screen as ready
  const r = parseHash();
  if (!location.hash || !routes[location.hash.replace(/^#\/?/, '').split(/[/?]/)[0]]) {
    history.replaceState(null, '', '#/library');
  }
  const mod = await routes[r.name]();
  if (my !== seq) return; // a newer navigation won
  try { await current?.cleanup?.(); } catch (e) { console.warn('cleanup', e); }
  view.replaceChildren();
  document.body.dataset.route = r.name;
  window.scrollTo(0, 0);
  mini.setAllowed(MINI.has(r.name));
  const el = document.createElement('div');
  el.className = `screen screen-${r.name}`;
  view.append(el);
  current = { name: r.name, cleanup: null };
  try {
    current.cleanup = await mod.mount(el, r);
  } catch (e) {
    if (e?.name === 'FolioError') console.warn(e.code, e.message); else console.error(e); // expected states only warn
    el.className = 'screen screen-error'; // app colours, not the reader's page
    const d = describeError(e), notes = e.sourceId ? `#/notes/${encodeURIComponent(e.sourceId)}` : null;
    // a deep link (e.g. from an exported note) to a book that is not in Folio on this device
    const away = d.code === 'nosource' && (r.name === 'book' || r.name === 'audio') ? linkPlace(r) : null;
    if (away) Object.assign(d, { title: 'Šīs grāmatas nav šajā ierīcē',
      text: 'Saite ved uz grāmatu, kas ir Folio citā ierīcē, vai saite atvērta pārlūkā, nevis instalētajā lietotnē (iPhone: atver Folio no sākuma ekrāna un pievieno grāmatu tur).' });
    el.innerHTML = `<div class="empty error-state" id="error-state" role="alert" data-code="${d.code}">
      <div class="empty-icon" aria-hidden="true">!</div><h2>${esc(d.title)}</h2><p>${esc(d.text)}</p>
      ${away ? `<div class="error-place" id="error-place">${away.title ? `<b>${esc(away.title)}</b>` : ''}<span>${esc(away.place)}</span></div>` : ''}
      <a class="btn primary" href="#/library">Uz bibliotēku</a>${notes ? `<a class="btn" href="${notes}" id="error-notes">Piezīmes</a>` : ''}</div>`;
  }
  if (my === seq) { document.body.dataset.readyHash = location.hash; document.body.dataset.ready = '1'; }
}
window.addEventListener('hashchange', render);

/** the place a deep link points to, readable: &l= from the export, else from the link itself; &s= = the title */
export function linkPlace(r) {
  const q = r.query, label = q.get('l')?.trim();
  let place = label || '';
  if (!place && r.name === 'audio' && q.get('at')) {
    const [f, t] = q.get('at').split(':');
    place = `${(+f || 0) + 1}. fails · ${fmtTime(+t || 0)}`;
  } else if (!place && q.get('page')) place = `lpp. ${parseInt(q.get('page'), 10) || 1}`;
  else if (!place) place = q.get('at') ? 'vieta grāmatā' : '';
  return { title: q.get('s')?.trim() || '', place: place || (r.name === 'audio' ? 'audiogrāmata' : 'grāmata') };
}

// ---------- service worker + "new version" notice ----------
async function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  let reg;
  try { reg = await navigator.serviceWorker.register('./sw.js', { scope: './' }); }
  catch (e) { console.warn('SW register failed', e); return; }
  const hadController = !!navigator.serviceWorker.controller;
  const offer = w => {
    if (!w || !hadController) return; // the very first install is not an "update"
    const box = $('#update');
    box.hidden = false;
    $('#update-reload').onclick = () => { reloading = true; w.postMessage('skipWaiting'); };
  };
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (reloading) location.reload(); });
  if (reg.waiting) offer(reg.waiting);
  reg.addEventListener('updatefound', () => {
    const w = reg.installing;
    w?.addEventListener('statechange', () => { if (w.state === 'installed') offer(w); });
  });
  // check for a new version when the app comes back to the foreground
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  window.folioSW = reg;
}

initTheme(settings);
mini.init($('#mini-player'));
render();
registerSW();
window.folioApp = { go, parseHash, engine };
