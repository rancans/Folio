// Audio test page (risks R1 + R3).
import * as store from './store.js';
import { kv, notes as notesDB, log as logDB } from './db.js';
import { $, esc, fmtTime, fmtBytes, toast, openSheet, copyText, initPage } from './ui.js';

initPage();

const audio = $('#audio');
const POS_KEY = 'audio:pos';
const RATE_KEY = 'audio:rate';
const RATES = [0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.75, 1.8, 2, 2.25, 2.5];

const state = {
  items: [],        // stored file metadata (playlist order)
  idx: -1,          // current item index
  urls: new Map(),  // index -> object URL (current + prepared next)
  pendingSeek: null,
  lastSaved: 0,
};
window.folioAudio = { audio, state }; // for tests / debugging

// ---------- event log ----------
const logLines = [];
function renderLog() {
  $('#log').textContent = logLines.slice(-300).reverse().map(fmtLog).join('\n');
}
const fmtLog = e => `${e.ts.slice(11, 23)} ${e.type}${e.detail ? ' · ' + e.detail : ''}`;
async function ev(type, detail = '') {
  const e = { ts: new Date().toISOString(), type, detail: String(detail) };
  logLines.push(e); renderLog();
  try { await logDB.add(type, detail); } catch (err) { console.warn(err); }
}
const cur = () => state.items[state.idx];
const where = () => `${cur()?.name ?? '-'} @ ${fmtTime(audio.currentTime)}`;

// ---------- helpers ----------
function mimeFor(name, fallback) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (ext === 'mp3') return 'audio/mpeg';
  if (['m4a', 'm4b', 'aac', 'mp4'].includes(ext)) return 'audio/mp4';
  if (ext === 'wav') return 'audio/wav';
  return fallback || 'audio/mp4';
}

async function urlFor(i) {
  if (state.urls.has(i)) return state.urls.get(i);
  const m = state.items[i];
  const f = await store.getFile(m.id);
  // Re-wrap with the right MIME type: OPFS files come back without a usable type.
  // new Blob([file]) does not copy the bytes.
  const url = URL.createObjectURL(new Blob([f], { type: mimeFor(m.name, m.type) }));
  state.urls.set(i, url);
  return url;
}

function releaseUrls(keep) {
  for (const [i, u] of state.urls) if (!keep.includes(i)) { URL.revokeObjectURL(u); state.urls.delete(i); }
}

async function prepareNext() {
  const n = state.idx + 1;
  if (n < state.items.length) {
    try { await urlFor(n); } catch (e) { ev('error', 'prepare next: ' + e.message); }
  }
}

async function load(i, { at = 0, autoplay = false } = {}) {
  if (i < 0 || i >= state.items.length) return;
  state.idx = i;
  const url = await urlFor(i);
  releaseUrls([i, i + 1]);
  state.pendingSeek = at > 0 ? at : null;
  audio.src = url;
  ev('src', `${state.items[i].name} (#${i + 1})${at ? ' @ ' + fmtTime(at) : ''}`);
  updateMeta();
  renderFiles();
  if (autoplay) await play();
  prepareNext();
}

async function play() {
  try { await audio.play(); } catch (e) { ev('error', 'play(): ' + e.name + ' ' + e.message); }
}

async function savePos(reason) {
  const m = cur();
  if (!m || !isFinite(audio.currentTime)) return;
  state.lastSaved = Date.now();
  await kv.set(POS_KEY, { id: m.id, t: audio.currentTime, saved: new Date().toISOString(), reason });
}

// ---------- player UI ----------
const seek = $('#seek');
let seeking = false;
function updateTime() {
  const d = audio.duration, t = audio.currentTime;
  if (!seeking) { seek.max = isFinite(d) ? Math.floor(d) : 0; seek.value = Math.floor(t); }
  $('#elapsed').textContent = fmtTime(seeking ? +seek.value : t);
  $('#remaining').textContent = '-' + fmtTime((isFinite(d) ? d : 0) - (seeking ? +seek.value : t));
  $('#play').textContent = audio.paused ? '▶︎' : '❚❚';
}
seek.addEventListener('input', () => { seeking = true; updateTime(); });
seek.addEventListener('change', () => { audio.currentTime = +seek.value; seeking = false; });

function updateMeta() {
  const m = cur();
  $('#now').textContent = m ? m.name : 'Nekas nav izvēlēts';
  $('#now-sub').textContent = m ? `${state.idx + 1}/${state.items.length} · ${fmtBytes(m.size)} · ${m.backend}` : '';
  if ('mediaSession' in navigator && m) {
    const art = s => ({ src: new URL(`icons/icon-${s}.png`, location.href).href, sizes: `${s}x${s}`, type: 'image/png' });
    navigator.mediaSession.metadata = new MediaMetadata({
      title: m.name.replace(/\.[^.]+$/, ''),
      artist: 'Folio',
      album: `Fails ${state.idx + 1}/${state.items.length}`,
      artwork: [art(192), art(512)],
    });
  }
}

function updatePositionState() {
  if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
  const d = audio.duration;
  if (!isFinite(d) || d <= 0) return;
  try {
    navigator.mediaSession.setPositionState({ duration: d, playbackRate: audio.playbackRate, position: Math.min(audio.currentTime, d) });
  } catch (e) { console.warn(e); }
}

$('#play').onclick = () => audio.paused ? (state.idx < 0 ? load(0, { autoplay: true }) : play()) : audio.pause();
$('#back15').onclick = () => { audio.currentTime = Math.max(0, audio.currentTime - 15); };
$('#fwd30').onclick = () => { audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 30); };
$('#prev').onclick = () => prevTrack();
$('#next').onclick = () => nextTrack();

function prevTrack() {
  if (audio.currentTime > 5 || state.idx <= 0) audio.currentTime = 0;
  else load(state.idx - 1, { autoplay: !audio.paused });
}
function nextTrack() {
  if (state.idx + 1 < state.items.length) load(state.idx + 1, { autoplay: !audio.paused });
}

const rateSel = $('#rate');
rateSel.innerHTML = RATES.map(r => `<option value="${r}">${r}×</option>`).join('');
rateSel.onchange = () => { audio.playbackRate = +rateSel.value; kv.set(RATE_KEY, +rateSel.value); };

// ---------- audio events ----------
audio.addEventListener('loadedmetadata', () => {
  if (state.pendingSeek != null) { audio.currentTime = state.pendingSeek; state.pendingSeek = null; }
  audio.playbackRate = +rateSel.value;
  updateTime(); updatePositionState();
});
audio.addEventListener('timeupdate', () => {
  updateTime();
  if (!audio.paused && Date.now() - state.lastSaved > 5000) savePos('interval');
});
audio.addEventListener('play', () => { ev('play', where()); updateTime(); updatePositionState(); if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing'; });
audio.addEventListener('pause', () => { ev('pause', where()); updateTime(); savePos('pause'); if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused'; });
audio.addEventListener('seeked', () => { updateTime(); updatePositionState(); savePos('seek'); });
audio.addEventListener('ratechange', updatePositionState);
audio.addEventListener('stalled', () => ev('stalled', where()));
audio.addEventListener('waiting', () => ev('waiting', where()));
audio.addEventListener('error', () => ev('error', `media error ${audio.error?.code} ${audio.error?.message || ''}`));
audio.addEventListener('ended', () => {
  ev('ended', cur()?.name);
  const n = state.idx + 1;
  if (n >= state.items.length) { savePos('end'); return; }
  const url = state.urls.get(n);
  if (url) {
    // Synchronous switch inside the ended handler: required for locked-screen continuation on iOS.
    state.idx = n;
    state.pendingSeek = null;
    audio.src = url;
    audio.play().catch(e => ev('error', 'play() after ended: ' + e.name + ' ' + e.message));
    ev('src', `auto → ${state.items[n].name} (#${n + 1})`);
    releaseUrls([n, n + 1]);
    updateMeta(); renderFiles(); savePos('next');
    prepareNext();
  } else {
    ev('error', 'next URL not prepared, loading async');
    load(n, { autoplay: true });
  }
});

document.addEventListener('visibilitychange', () => {
  ev('visibilitychange', document.visibilityState + ' · ' + where());
  if (document.visibilityState === 'hidden') savePos('hidden');
});
window.addEventListener('pagehide', () => { savePos('pagehide'); });
window.addEventListener('pageshow', e => ev('pageshow', e.persisted ? 'bfcache' : ''));
document.addEventListener('freeze', () => ev('freeze'));
document.addEventListener('resume', () => ev('resume'));

// ---------- media session ----------
if ('mediaSession' in navigator) {
  const set = (action, fn) => {
    try { navigator.mediaSession.setActionHandler(action, d => { ev('ms:' + action, d?.seekTime ?? d?.seekOffset ?? ''); fn(d); }); }
    catch (e) { ev('ms-unsupported', action); }
  };
  set('play', () => play());
  set('pause', () => audio.pause());
  set('seekbackward', d => { audio.currentTime = Math.max(0, audio.currentTime - (d?.seekOffset || 15)); });
  set('seekforward', d => { audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + (d?.seekOffset || 30)); });
  set('previoustrack', () => prevTrack());
  set('nexttrack', () => nextTrack());
  set('seekto', d => {
    if (d.fastSeek && 'fastSeek' in audio) audio.fastSeek(d.seekTime);
    else audio.currentTime = d.seekTime;
    updatePositionState();
  });
}

// ---------- file picking / storage ----------
$('#noaccept').onchange = e => {
  if (e.target.checked) $('#pick').removeAttribute('accept');
  else $('#pick').setAttribute('accept', '.mp3,.m4a,.m4b,.aac,.mp4,.wav');
};

$('#pick').addEventListener('change', async e => {
  const files = [...e.target.files];
  if (!files.length) return;
  const prog = $('#prog'), txt = $('#prog-text');
  prog.hidden = false;
  store.persist().then(p => ev('persist()', p));
  for (let k = 0; k < files.length; k++) {
    const f = files[k];
    const id = `audio:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const t0 = performance.now();
    try {
      const meta = await store.put(id, f, (w, total) => {
        prog.value = total ? w / total : 1;
        txt.textContent = `${k + 1}/${files.length} ${f.name}: ${fmtBytes(w)} / ${fmtBytes(total)} (${Math.round(100 * w / (total || 1))}%)`;
      });
      ev('stored', `${f.name} ${fmtBytes(f.size)} via ${meta.backend} in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    } catch (err) {
      ev('error', `store ${f.name}: ${err.name} ${err.message}`);
      txt.textContent = `Kļūda: ${f.name}: ${err.message}`;
    }
  }
  prog.hidden = true;
  if (!txt.textContent.startsWith('Kļūda')) txt.textContent = 'Gatavs.';
  e.target.value = '';
  await refreshItems();
  if (state.idx < 0 && state.items.length) await load(0);
  else prepareNext();
  refreshStorage();
});

async function refreshItems() {
  const curId = cur()?.id;
  state.items = await store.list('audio:');
  const i = state.items.findIndex(m => m.id === curId);
  if (curId && i !== state.idx) {
    // indices shifted – rebuild URL map
    for (const u of state.urls.values()) URL.revokeObjectURL(u);
    state.urls.clear();
    state.idx = i;
    if (i >= 0) { state.urls.set(i, audio.src); }
  }
  renderFiles();
}

function renderFiles() {
  const ul = $('#files');
  if (!state.items.length) { ul.innerHTML = '<li class="muted">Nav saglabātu failu</li>'; return; }
  ul.innerHTML = state.items.map((m, i) => `<li class="${i === state.idx ? 'active' : ''}" data-i="${i}">
    <span class="grow" data-play="${i}">${i === state.idx ? '▶︎ ' : ''}${esc(m.name)}<br><span class="muted">${fmtBytes(m.size)} · ${m.backend}</span></span>
    <button class="danger" data-del="${i}" aria-label="Dzēst">✕</button></li>`).join('');
}
$('#files').addEventListener('click', async e => {
  const del = e.target.closest('[data-del]');
  if (del) {
    const m = state.items[+del.dataset.del];
    if (!confirm(`Dzēst ${m.name}?`)) return;
    if (m.id === cur()?.id) { audio.pause(); audio.removeAttribute('src'); audio.load(); state.idx = -1; }
    await store.delete(m.id);
    for (const u of state.urls.values()) URL.revokeObjectURL(u);
    state.urls.clear();
    ev('deleted', m.name);
    await refreshItems(); refreshStorage(); updateMeta();
    return;
  }
  const p = e.target.closest('[data-play]');
  if (p) load(+p.dataset.play, { autoplay: true });
});

async function refreshStorage() {
  const [est, pers, be] = await Promise.all([store.estimate(), store.persisted(), store.backend()]);
  const total = state.items.reduce((s, m) => s + m.size, 0);
  $('#storage').innerHTML = `Aizmugure: <b>${be}</b><br>` +
    (est ? `Izmantots: ${fmtBytes(est.usage)} no ${fmtBytes(est.quota)} (${(100 * est.usage / est.quota).toFixed(1)}%)<br>` : 'estimate() nav pieejams<br>') +
    `Audio faili: ${state.items.length}, ${fmtBytes(total)}<br>` +
    `Pastāvīga (persisted): <b>${pers === null ? 'nav API' : pers ? 'jā' : 'nē'}</b>`;
}
$('#persist').onclick = async () => { const r = await store.persist(); ev('persist()', r); toast('persist() → ' + r); refreshStorage(); };
$('#refresh').onclick = () => refreshStorage();

// ---------- notes ----------
$('#note').onclick = async () => {
  const m = cur();
  if (!m) { toast('Vispirms izvēlies failu'); return; }
  const wasPlaying = !audio.paused;
  audio.pause();
  const t = audio.currentTime;
  const text = await openSheet({ title: `Piezīme · ${fmtTime(t)}`, quote: m.name });
  if (text !== null) {
    await notesDB.add({ kind: 'audio', fileId: m.id, fileName: m.name, t, hms: fmtTime(t), text });
    ev('note', `${fmtTime(t)} ${text.slice(0, 40)}`);
    toast('Piezīme saglabāta');
    renderNotes();
  }
  if (wasPlaying) play();
};

async function renderNotes() {
  const list = (await notesDB.where(n => n.kind === 'audio')).sort((a, b) => b.created.localeCompare(a.created));
  const ul = $('#notes');
  if (!list.length) { ul.innerHTML = '<li class="muted">Nav piezīmju</li>'; return; }
  ul.innerHTML = list.map(n => `<li data-note="${n.id}"><span class="grow"><b>${n.hms}</b> ${esc(n.text) || '<i class="muted">(tukša)</i>'}<br><span class="muted">${esc(n.fileName)}</span></span>
    <button class="danger" data-ndel="${n.id}" aria-label="Dzēst">✕</button></li>`).join('');
  ul.dataset.count = list.length;
}
$('#notes').addEventListener('click', async e => {
  const del = e.target.closest('[data-ndel]');
  if (del) { await notesDB.del(+del.dataset.ndel); renderNotes(); return; }
  const li = e.target.closest('[data-note]');
  if (!li) return;
  const n = (await notesDB.all()).find(x => x.id === +li.dataset.note);
  const i = state.items.findIndex(m => m.id === n.fileId);
  if (i < 0) { toast('Fails vairs nav saglabāts'); return; }
  if (i === state.idx) audio.currentTime = n.t;
  else load(i, { at: n.t, autoplay: !audio.paused });
  ev('note-jump', n.hms);
});

// ---------- log buttons ----------
$('#copylog').onclick = async () => {
  const all = await logDB.all();
  const text = `Folio audio žurnāls (${navigator.userAgent})\n` + all.map(fmtLog).map((l, i) => all[i].ts.slice(0, 10) + ' ' + l).join('\n');
  toast((await copyText(text)) ? `Nokopēts (${all.length} ieraksti)` : 'Neizdevās nokopēt');
};
$('#clearlog').onclick = async () => { if (!confirm('Notīrīt žurnālu?')) return; await logDB.clear(); logLines.length = 0; renderLog(); };

// ---------- init ----------
(async () => {
  logLines.push(...(await logDB.all()).slice(-300));
  ev('page load', document.visibilityState);
  const rate = (await kv.get(RATE_KEY)) ?? 1;
  rateSel.value = String(rate);
  if (rateSel.value === '') rateSel.value = '1';
  await refreshItems();
  refreshStorage();
  renderNotes();
  const pos = await kv.get(POS_KEY);
  const i = pos ? state.items.findIndex(m => m.id === pos.id) : -1;
  if (i >= 0) { await load(i, { at: pos.t }); ev('restore', `${state.items[i].name} @ ${fmtTime(pos.t)}`); }
  else if (state.items.length) await load(0);
  updateTime();
  document.body.dataset.ready = '1';
})();
