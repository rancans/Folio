// App shell: hash router, service worker + update notice, mini player.
// Routes:  #/library   #/book/<id>[?at=<cfi>]   #/audio/<id>[?at=<file>:<sec>]   #/notes/<id>   #/settings
import { $ } from './ui.js';
import { engine } from './audio-engine.js';
import * as mini from './screens/mini-player.js';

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
    console.error(e);
    el.innerHTML = `<div class="empty"><h2>Kļūda</h2><p class="muted"></p><a class="btn" href="#/library">Uz bibliotēku</a></div>`;
    el.querySelector('p').textContent = e.message;
  }
  if (my === seq) { document.body.dataset.readyHash = location.hash; document.body.dataset.ready = '1'; }
}
window.addEventListener('hashchange', render);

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

mini.init($('#mini-player'));
render();
registerSW();
window.folioApp = { go, parseHash, engine };
