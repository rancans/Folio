// Device / capability info page.
import * as store from './store.js';
import { $, esc, fmtBytes, copyText, toast, isStandalone, initPage, VERSION } from './ui.js';

initPage();
let rows = [];

async function swStatus() {
  if (!('serviceWorker' in navigator)) return 'nav atbalstīts';
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg) return 'nav reģistrēts';
  const keys = await caches.keys();
  return `${reg.active ? 'aktīvs' : reg.installing ? 'instalējas' : 'gaida'}; controller: ${navigator.serviceWorker.controller ? 'jā' : 'nē'}; cache: ${keys.join(', ')}`;
}

async function render() {
  const caps = await store.capabilities();
  const est = await store.estimate();
  const ms = 'mediaSession' in navigator;
  rows = [
    ['Build', VERSION],
    ['userAgent', navigator.userAgent],
    ['navigator.standalone', String(navigator.standalone)],
    ['display-mode standalone', String(matchMedia('(display-mode: standalone)').matches)],
    ['Režīms', isStandalone() ? 'instalēta lietotne' : 'pārlūks'],
    ['OPFS (getDirectory)', caps.opfs ? 'jā' : `nē ${caps.opfsError ?? ''}`],
    ['createWritable', caps.createWritable ? 'jā' : 'nē'],
    ['createSyncAccessHandle (galvenajā pavedienā redzams)', caps.syncAccessHandle ? 'jā' : 'nē (normāli – tikai Worker)'],
    ['Krātuves aizmugure (izvēlētā)', await store.backend()],
    ['storage.estimate', est ? `${fmtBytes(est.usage)} / ${fmtBytes(est.quota)}` : 'nav'],
    ['storage.persisted', String(await store.persisted())],
    ['Media Session', ms ? 'jā' : 'nē'],
    ['setPositionState', ms && 'setPositionState' in navigator.mediaSession ? 'jā' : 'nē'],
    ['navigator.share', 'share' in navigator ? 'jā' : 'nē'],
    ['navigator.canShare', 'canShare' in navigator ? 'jā' : 'nē'],
    ['Clipboard API', navigator.clipboard?.writeText ? 'jā' : 'nē'],
    ['Service worker', await swStatus()],
    ['Ekrāns', `${screen.width}×${screen.height} @${devicePixelRatio}x`],
  ];
  $('#info').innerHTML = rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('');
  document.body.dataset.ready = '1';
}
$('#persist').onclick = async () => { toast('persist() → ' + await store.persist()); render(); };
$('#copy').onclick = async () => toast((await copyText(rows.map(r => r.join(': ')).join('\n'))) ? 'Nokopēts' : 'Neizdevās');
render();
