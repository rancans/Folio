// Export / deep link test page (R4, R5).
import { sampleNote } from './markdown.js';
import { kv } from './db.js';
import * as store from './store.js';
import { $, esc, copyText, isStandalone, initPage } from './ui.js';

initPage();

const appUrl = new URL('test-share.html', location.href).href;
const md = sampleNote(appUrl);
window.folioShare = { md };
$('#md').textContent = md;

const result = msg => {
  const line = `${new Date().toLocaleTimeString('lv-LV')} ${msg}`;
  const el = $('#result');
  el.textContent = el.textContent === '—' ? line : line + '\n' + el.textContent;
};

async function shareFile(name, type) {
  const file = new File([md], name, { type });
  const data = { files: [file] };
  if (!navigator.share) { result(`${name}: navigator.share nav pieejams`); return; }
  const can = navigator.canShare ? navigator.canShare(data) : 'nav canShare';
  result(`${name}: canShare = ${can}`);
  try {
    await navigator.share(data);
    result(`${name}: share() OK`);
  } catch (e) {
    result(`${name}: share() ${e.name}: ${e.message}`);
  }
}
$('#share-md').onclick = () => shareFile('Folio tests.md', 'text/markdown');
$('#share-txt').onclick = () => shareFile('Folio tests.txt', 'text/plain');
$('#download').onclick = () => {
  const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }));
  const a = document.createElement('a');
  a.href = url; a.download = 'Folio tests.md';
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  result('download: <a download> nospiests');
};
$('#copy').onclick = async () => result('copy: ' + ((await copyText(md)) ? 'OK' : 'neizdevās'));

const obs = `obsidian://new?vault=Max&file=50_Lasisana/Folio%20tests&content=${encodeURIComponent(md)}&overwrite=true`;
$('#obsidian').href = obs;
$('#obsidian').onclick = () => result('obsidian:// saite atvērta');
$('#obs-len').textContent = `URI garums: ${obs.length} rakstzīmes`;

// ---------- deep link context (R5) ----------
async function renderCtx() {
  const h = new URLSearchParams(location.hash.slice(1));
  // A marker written on first visit: if Safari and the installed app share storage, both show the same marker.
  let marker = await kv.get('marker');
  if (!marker) {
    marker = { id: Math.random().toString(36).slice(2, 8), created: new Date().toISOString(), context: isStandalone() ? 'app' : 'browser' };
    await kv.set('marker', marker);
  }
  const files = await store.list();
  const rows = [
    ['location.hash', location.hash || '(tukšs)'],
    ['open', h.get('open') ?? '—'],
    ['at', h.get('at') ?? '—'],
    ['navigator.standalone', String(navigator.standalone)],
    ['display-mode: standalone', String(matchMedia('(display-mode: standalone)').matches)],
    ['Konteksts', isStandalone() ? 'INSTALĒTĀ LIETOTNE' : 'PĀRLŪKS (Safari)'],
    ['Krātuves marķieris', `${marker.id} (izveidots ${marker.context}, ${marker.created.slice(0, 16)})`],
    ['Saglabātie faili', String(files.length)],
    ['Testa saite', `<a href="test-share.html#open=test-0001&at=754">#open=test-0001&amp;at=754</a>`],
  ];
  $('#ctx').innerHTML = rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${k === 'Testa saite' ? v : esc(v)}</td></tr>`).join('');
  document.body.dataset.ready = '1';
}
addEventListener('hashchange', renderCtx);
renderCtx();
