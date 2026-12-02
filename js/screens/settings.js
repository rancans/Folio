// Settings (#/settings) – minimal in phase 1: storage, version, furthest-position threshold.
import { $, fmtBytes, toast, isStandalone, icon, VERSION } from '../ui.js';
import * as store from '../store.js';
import { settings, stats, SCHEMA_VERSION } from '../db.js';

export async function mount(el) {
  el.innerHTML = `
    <div class="nav-row"><a class="back-link" href="#/library">${icon.back}Bibliotēka</a></div>
    <header class="page-head"><h1>Iestatījumi</h1></header>
    <div class="section-title">Krātuve</div>
    <div class="group">
      <div class="cell"><span>Izmantots</span><span class="val" id="usage">…</span></div>
      <div class="cell"><span>Bibliotēkā</span><span class="val" id="lib-size">…</span></div>
      <div class="cell"><span>Pastāvīga krātuve</span><span class="val" id="persisted">…</span></div>
      <div class="cell"><span>Kur glabājas faili</span><span class="val" id="backend">…</span></div>
      <button type="button" class="cell cell-btn" id="persist">Pieprasīt pastāvīgu krātuvi</button>
    </div>
    <p class="group-foot">Pastāvīgu krātuvi iOS piešķir instalētai lietotnei (sākuma ekrānā). Bez tās iOS var izdzēst failus, ja lietotne netiek ilgi atvērta.</p>
    <div class="section-title">Atskaņošana</div>
    <div class="group">
      <label class="cell"><span>Tālākās vietas slieksnis</span><span class="val"><input type="number" id="furthest" min="5" max="3600" step="5" inputmode="numeric"> s</span></label>
    </div>
    <p class="group-foot">Ja pārtin atpakaļ vairāk par šo laiku, Folio atcerēsies tālāko noklausīto vietu un piedāvās uz to atgriezties (2. fāze).</p>
    <div class="section-title">Par lietotni</div>
    <div class="group">
      <div class="cell"><span>Versija</span><span class="val" id="version" data-version>${VERSION}</span></div>
      <div class="cell"><span>Datu shēma</span><span class="val">${SCHEMA_VERSION}</span></div>
      <div class="cell"><span>Režīms</span><span class="val">${isStandalone() ? 'instalēta lietotne' : 'pārlūks'}</span></div>
      <div class="cell"><span>Bezsaistē</span><span class="val" id="sw">…</span></div>
      <a class="cell cell-link" href="lab/index.html"><span>Laboratorija (fāzes 0 testi)</span><span class="val">›</span></a>
    </div>`;

  async function refresh() {
    const [est, pers, be, st] = await Promise.all([store.estimate(), store.persisted(), store.backend(), stats()]);
    $('#usage', el).textContent = est ? `${fmtBytes(est.usage)} no ${fmtBytes(est.quota)}` : 'nav zināms';
    $('#lib-size', el).textContent = `${st.sources} avoti · ${st.files} faili · ${fmtBytes(st.bytes)}`;
    $('#persisted', el).textContent = pers === null ? 'nav atbalstīta' : pers ? 'Jā' : 'Nē';
    $('#persist', el).hidden = !!pers;
    $('#backend', el).textContent = { 'opfs-writable': 'OPFS', 'opfs-worker': 'OPFS (worker)', idb: 'IndexedDB' }[be] ?? be;
    const reg = await navigator.serviceWorker?.getRegistration?.();
    $('#sw', el).textContent = reg?.active ? 'gatavs' : 'nav gatavs';
  }
  $('#persist', el).onclick = async () => { const r = await store.persist(); await settings.set('persistResult', r); toast(r ? 'Krātuve ir pastāvīga' : 'Pārlūks atteica'); refresh(); };
  const f = $('#furthest', el);
  f.value = await settings.get('furthestThresholdSec');
  f.onchange = async () => {
    const v = Math.round(+f.value);
    if (!(v >= 5 && v <= 3600)) { toast('No 5 līdz 3600 sekundēm'); f.value = await settings.get('furthestThresholdSec'); return; }
    await settings.set('furthestThresholdSec', v);
    toast('Saglabāts');
  };
  await refresh();
}
