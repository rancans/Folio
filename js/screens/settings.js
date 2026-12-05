// Settings (#/settings): appearance (phase 6), storage, backup (phase 5), Obsidian vault, playback, about.
import { $, fmtBytes, toast, isStandalone, icon, VERSION } from '../ui.js';
import * as store from '../store.js';
import { settings, stats, SCHEMA_VERSION } from '../db.js';
import { esc } from '../ui.js';
import { runBackup, importBackup, missingFiles } from '../backup.js';
import { when } from './notes.js';
import { THEMES, applyTheme, current as currentTheme } from '../theme.js';

const fmtPct = f => (f < 0.01 ? '< 1 %' : `${Math.round(f * 100)} %`);

export async function mount(el) {
  el.innerHTML = `
    <div class="nav-row"><a class="back-link" href="#/library">${icon.back}Bibliotēka</a></div>
    <header class="page-head"><h1>Iestatījumi</h1></header>
    <div class="section-title" id="theme-title">Izskats</div>
    <div class="group group-pad">
      <div class="segmented seg3" id="app-theme" role="group" aria-labelledby="theme-title">${Object.entries(THEMES).map(([k, v]) =>
        `<button type="button" data-app-theme="${k}" aria-pressed="false">${v}</button>`).join('')}</div>
    </div>
    <p class="group-foot">Auto seko iPhone gaišajam/tumšajam režīmam. Grāmatas lapas krāsu izvēlas lasītājā (Aa).</p>
    <div class="section-title">Krātuve</div>
    <div class="group">
      <div class="cell cell-usage"><span>Izmantots</span><span class="val" id="usage">…</span>
        <div class="bar thin usage-bar" aria-hidden="true"><div id="usage-bar" style="width:0"></div></div></div>
      <div class="cell storage-warn" id="storage-warn" role="alert" hidden></div>
      <div class="cell"><span>Bibliotēkā</span><span class="val" id="lib-size">…</span></div>
      <div class="cell"><span>Pastāvīga krātuve</span><span class="val" id="persisted">…</span></div>
      <div class="cell"><span>Kur glabājas faili</span><span class="val" id="backend">…</span></div>
      <button type="button" class="cell cell-btn" id="persist">Pieprasīt pastāvīgu krātuvi</button>
    </div>
    <p class="group-foot">Pastāvīgu krātuvi iOS piešķir instalētai lietotnei (sākuma ekrānā). Bez tās iOS var izdzēst failus, ja lietotne netiek ilgi atvērta.</p>
    <div class="section-title">Rezerves kopija</div>
    <div class="group" id="backup-group">
      <button type="button" class="cell cell-btn" id="backup-export">Eksportēt visu</button>
      <button type="button" class="cell cell-btn" id="backup-import">Importēt rezervi</button>
      <div class="cell"><span>Pēdējā rezerves kopija</span><span class="val" id="backup-last">…</span></div>
    </div>
    <input type="file" id="backup-input" accept="application/json,.json" hidden>
    <p class="group-foot">Viens JSON fails ar visām piezīmēm (arī dzēstajām), grāmatu sarakstu un iestatījumiem – bez pašiem grāmatu failiem. Importējot piezīmes tiek apvienotas: dublikāti neveidojas, jaunākā versija uzvar.</p>
    <div id="missing-wrap" hidden><div class="section-title">Trūkst failu</div>
      <div class="group" id="missing-list"></div>
      <p class="group-foot">Piezīmes ir saglabātas. Pievieno grāmatu ar to pašu nosaukumu un autoru – piezīmes tai pievienosies.</p></div>
    <div class="section-title">Obsidian</div>
    <div class="group">
      <label class="cell"><span>Krātuve (vault)</span><span class="val"><input type="text" id="vault" class="text-input" autocapitalize="off" autocomplete="off"></span></label>
    </div>
    <p class="group-foot">Mapes: 50_Lasisana/Gramatas, 50_Lasisana/Audiogramatas, 50_Lasisana/PDF, 50_Lasisana/Video. “Atvērt Obsidian” izmanto šo krātuves nosaukumu.</p>
    <div class="section-title">Atskaņošana</div>
    <div class="group">
      <label class="cell"><span>Tālākās vietas slieksnis</span><span class="val"><input type="number" id="furthest" min="5" max="3600" step="5" inputmode="numeric"> s</span></label>
    </div>
    <p class="group-foot">Tālākā vieta tiek fiksēta, kad no vienas vietas bez pārtīšanas noklausīts vismaz tik ilgi.</p>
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
    const share = est?.quota ? est.usage / est.quota : null;
    $('#usage', el).textContent = est ? `${fmtBytes(est.usage)} no ${fmtBytes(est.quota)}${share != null ? ` · ${fmtPct(share)}` : ''}` : 'nav zināms';
    $('#usage-bar', el).style.width = `${Math.min(100, (share ?? 0) * 100)}%`;
    const warn = $('#storage-warn', el);
    warn.hidden = !(share >= 0.8);
    warn.textContent = share >= 0.95 ? 'Krātuve gandrīz pilna – jauni faili var netikt saglabāti. Izdzēs izlasītās grāmatas.'
      : 'Krātuve aizpildīta par vairāk nekā 80 %. Apsver izlasīto grāmatu dzēšanu.';
    const one = n => n % 10 === 1 && n % 100 !== 11;
    $('#lib-size', el).textContent = `${st.sources} ${one(st.sources) ? 'avots' : 'avoti'} · ${st.files} ${one(st.files) ? 'fails' : 'faili'} · ${fmtBytes(st.bytes)}`;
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
  // ---------- appearance ----------
  const renderTheme = () => { for (const b of el.querySelectorAll('[data-app-theme]')) b.setAttribute('aria-pressed', String(b.dataset.appTheme === currentTheme())); };
  $('#app-theme', el).onclick = async e => {
    const b = e.target.closest('[data-app-theme]'); if (!b) return;
    applyTheme(b.dataset.appTheme); renderTheme();
    await settings.set('appTheme', b.dataset.appTheme);
  };
  renderTheme();
  // ---------- backup ----------
  async function renderBackup() {
    const last = await settings.get('lastBackupAt');
    $('#backup-last', el).textContent = last ? when(last) : 'nekad';
    const miss = await missingFiles();
    $('#missing-wrap', el).hidden = !miss.length;
    $('#missing-list', el).innerHTML = miss.map(s => `<a class="cell cell-link" href="#/notes/${encodeURIComponent(s.id)}"><span>Trūkst fails: ${esc(s.title)}</span><span class="val">›</span></a>`).join('');
  }
  $('#backup-export', el).onclick = async () => {
    const r = await runBackup();
    if (r === 'cancelled') return;
    toast(r === 'shared' ? 'Rezerves kopija saglabāta' : 'Rezerves kopija lejupielādēta');
    renderBackup();
  };
  const bin = $('#backup-input', el);
  $('#backup-import', el).onclick = () => bin.click();
  bin.onchange = async () => {
    const f = bin.files[0]; bin.value = '';
    if (!f) return;
    try {
      const r = await importBackup(JSON.parse(await f.text()));
      el.dataset.lastImport = JSON.stringify(r); // tests
      toast(`Importēts: ${r.notesAdded} jaunas, ${r.notesUpdated} atjaunotas piezīmes${r.sourcesAdded ? `, ${r.sourcesAdded} avoti bez faila` : ''}`, 4000);
    } catch (e) { console.error(e); toast('Neizdevās importēt: ' + e.message, 5000); }
    renderBackup();
  };
  const v = $('#vault', el);
  v.value = (await settings.get('obsidianVault')) || 'Max';
  v.onchange = async () => { await settings.set('obsidianVault', v.value.trim() || 'Max'); toast('Saglabāts'); };
  await renderBackup();
  await refresh();
}
