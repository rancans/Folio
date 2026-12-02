// YouTube prototype (step Y0), shared by lab/youtube.html (mode A: no YouTube script, raw postMessage)
// and lab/youtube-api.html (mode B: the official iframe API). Throwaway lab code: not part of the app.
import { initPage, $, esc, toast, openSheet, copyText } from './ui.js';

// ---------------------------------------------------------------- parsing
const ID_RE = /^[A-Za-z0-9_-]{11}$/;
const HOSTS = /(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be)$/i;

/** "90", "90s", "1m30s", "1h2m3s", "1:30", "1:02:03" → seconds (null if not a time) */
export function parseTime(v) {
  if (v == null) return null;
  v = String(v).trim().toLowerCase();
  if (!v) return null;
  if (/^\d+(\.\d+)?$/.test(v)) return Math.floor(+v);
  if (/^\d+(:\d{1,2}){1,2}$/.test(v)) return v.split(':').reduce((a, n) => a * 60 + +n, 0);
  const m = v.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  if (!m || !(m[1] || m[2] || m[3])) return null;
  return (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
}

/** a YouTube link (watch?v=, youtu.be/, shorts/, live/, embed/, v/) or a bare id → { id, start } or null */
export function parseYouTube(input) {
  const s = String(input ?? '').trim();
  if (ID_RE.test(s)) return { id: s, start: 0 };
  let u;
  try { u = new URL(/^[a-z]+:\/\//i.test(s) ? s : 'https://' + s); } catch { return null; }
  if (!HOSTS.test(u.hostname)) return null;
  let id = null;
  const parts = u.pathname.split('/').filter(Boolean);
  if (/youtu\.be$/i.test(u.hostname)) id = parts[0];
  else if (parts[0] === 'watch') id = u.searchParams.get('v');
  else if (['shorts', 'live', 'embed', 'v', 'e'].includes(parts[0])) id = parts[1];
  else if (u.searchParams.get('v')) id = u.searchParams.get('v');
  if (!id || !ID_RE.test(id)) return null;
  const hash = new URLSearchParams(u.hash.replace(/^#/, ''));
  const start = parseTime(u.searchParams.get('t') ?? u.searchParams.get('start') ?? hash.get('t')) ?? 0;
  return { id, start };
}

/** seconds → HH:MM:SS.s */
export function fmtClock(sec) {
  if (sec == null || !isFinite(sec)) return '—';
  const neg = sec < 0; sec = Math.abs(sec);
  const t = Math.round(sec * 10) / 10;
  const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = t % 60;
  return (neg ? '−' : '') + `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`;
}

export const STATES = { '-1': 'nav sākts', 0: 'beidzies', 1: 'atskaņo', 2: 'pauze', 3: 'ielādē (buferē)', 5: 'gatavs (ievietots)' };
export const ERRORS = {
  2: 'nederīgs parametrs (nepareizs video ID)',
  5: 'HTML5 atskaņotāja kļūda (šo video nevar atskaņot šeit)',
  100: 'video nav atrasts (izdzēsts vai privāts)',
  101: 'īpašnieks aizliedzis iegulšanu (embedding forbidden)',
  // 150 officially = 101, but YouTube also sends it when it refuses playback for this device/network (bot check)
  150: 'īpašnieks aizliedzis iegulšanu (embedding forbidden) – vai YouTube atteica atskaņot šai ierīcei/tīklam',
  153: 'atskaņotāja konfigurācijas kļūda (trūkst Referer / origin)',
};
export const errorText = code => `${code} – ${ERRORS[code] ?? 'nezināma kļūda'}`;

const YT_ORIGINS = new Set(['https://www.youtube-nocookie.com', 'https://www.youtube.com']);
const EMBED = 'https://www.youtube-nocookie.com';
const fmtRate = r => String(r).replace('.', ',');

// ---------------------------------------------------------------- drivers
// A driver plays one video in `box` and reports through `on`:
//   on.info(partial)   – any of { currentTime, duration, playerState, playbackRate, title, author }
//   on.event(name, v)  – 'ready' | 'state' | 'rate' | 'error'
//   on.raw(obj)        – every raw message/event (for the log and the counter)
// and offers play(), pause(), seek(t), setRate(r), destroy().

/** mode A: our own iframe, the documented widget postMessage protocol, no YouTube script on the page */
export function driverA(box, { id, start }, on) {
  const iframe = document.createElement('iframe');
  const q = new URLSearchParams({ enablejsapi: '1', playsinline: '1', origin: location.origin, rel: '0' });
  if (start) q.set('start', String(start));
  iframe.src = `${EMBED}/embed/${id}?${q}`;
  iframe.title = 'YouTube video';
  iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
  iframe.referrerPolicy = 'strict-origin-when-cross-origin';
  iframe.setAttribute('allowfullscreen', '');
  box.replaceChildren(iframe);
  const send = obj => iframe.contentWindow?.postMessage(JSON.stringify({ ...obj, id: 1, channel: 'widget' }), EMBED);
  let heard = false, timer = null, tries = 0;
  const listen = () => {
    clearInterval(timer);
    tries = 0;
    const ping = () => { if (heard || ++tries > 120) { clearInterval(timer); return; } send({ event: 'listening' }); };
    ping(); timer = setInterval(ping, 250);
  };
  iframe.addEventListener('load', listen);
  const onMsg = e => {
    if (!YT_ORIGINS.has(e.origin) || e.source !== iframe.contentWindow) return;
    let d = e.data;
    if (typeof d === 'string') { try { d = JSON.parse(d); } catch { return; } }
    if (!d || typeof d !== 'object') return;
    on.raw(d);
    if (!heard) {
      heard = true; clearInterval(timer);
      for (const ev of ['onReady', 'onStateChange', 'onPlaybackRateChange', 'onError']) send({ event: 'command', func: 'addEventListener', args: [ev] });
    }
    const info = d.info;
    switch (d.event) {
      case 'initialDelivery': case 'infoDelivery': case 'onReady':
        if (info && typeof info === 'object') {
          const p = {};
          if (typeof info.currentTime === 'number') p.currentTime = info.currentTime;
          if (typeof info.duration === 'number') p.duration = info.duration;
          if (typeof info.playerState === 'number') p.playerState = info.playerState;
          if (typeof info.playbackRate === 'number') p.playbackRate = info.playbackRate;
          if (info.videoData) { p.title = info.videoData.title; p.author = info.videoData.author; }
          if (Object.keys(p).length) on.info(p);
        }
        if (d.event === 'onReady') on.event('ready');
        break;
      case 'onStateChange': on.info({ playerState: +info }); on.event('state', +info); break;
      case 'onPlaybackRateChange': on.info({ playbackRate: +info }); on.event('rate', +info); break;
      case 'onError': on.event('error', +info); break;
    }
  };
  addEventListener('message', onMsg);
  const cmd = (func, args = []) => send({ event: 'command', func, args });
  return {
    name: 'A',
    iframe,
    play: () => cmd('playVideo'),
    pause: () => cmd('pauseVideo'),
    seek: t => cmd('seekTo', [Math.max(0, t), true]),
    setRate: r => cmd('setPlaybackRate', [r]),
    relisten: listen,
    destroy() { clearInterval(timer); removeEventListener('message', onMsg); iframe.remove(); },
  };
}

let apiPromise = null;
/** load https://www.youtube.com/iframe_api once (only allowed by the CSP of youtube-api.html) */
function loadApi() {
  return apiPromise ??= new Promise((resolve, reject) => {
    if (window.YT?.Player) { resolve(window.YT); return; }
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { prev?.(); resolve(window.YT); };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => { apiPromise = null; reject(new Error('iframe_api neielādējās (tīkls vai CSP)')); };
    document.head.append(s);
  });
}

/** mode B: YouTube's official iframe API (iframe_api + www-widgetapi.js) */
export function driverB(box, { id, start }, on) {
  const host = document.createElement('div');
  box.replaceChildren(host);
  let player = null, poll = null, dead = false, iframe = null;
  const snapshot = () => {
    if (!player?.getCurrentTime) return;
    const v = player.getVideoData?.() ?? {};
    on.info({ currentTime: player.getCurrentTime(), duration: player.getDuration(), playerState: player.getPlayerState(),
      playbackRate: player.getPlaybackRate(), title: v.title, author: v.author });
  };
  // count/log the raw widget messages too, so both modes are measured the same way
  const onMsg = e => {
    if (!YT_ORIGINS.has(e.origin) || !iframe || e.source !== iframe.contentWindow) return;
    let d = e.data;
    if (typeof d === 'string') { try { d = JSON.parse(d); } catch { return; } }
    if (d && typeof d === 'object') on.raw(d);
  };
  addEventListener('message', onMsg);
  loadApi().then(YT => {
    if (dead) return;
    player = new YT.Player(host, {
      host: EMBED, videoId: id, width: '100%', height: '100%',
      playerVars: { playsinline: 1, rel: 0, origin: location.origin, ...(start ? { start } : {}) },
      events: {
        onReady: () => { snapshot(); on.event('ready'); },
        onStateChange: e => { on.info({ playerState: e.data }); on.event('state', e.data); snapshot(); },
        onPlaybackRateChange: e => { on.info({ playbackRate: e.data }); on.event('rate', e.data); },
        onError: e => on.event('error', e.data),
      },
    });
    iframe = player.getIframe?.() ?? box.querySelector('iframe');
    iframe?.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    poll = setInterval(snapshot, 250);
  }, e => on.event('error', e.message));
  return {
    name: 'B',
    get iframe() { return iframe; },
    play: () => player?.playVideo?.(),
    pause: () => player?.pauseVideo?.(),
    seek: t => player?.seekTo?.(Math.max(0, t), true),
    setRate: r => player?.setPlaybackRate?.(r),
    destroy() { dead = true; clearInterval(poll); removeEventListener('message', onMsg); try { player?.destroy?.(); } catch {} box.replaceChildren(); },
  };
}

// ---------------------------------------------------------------- page
const NOTES_KEY = 'folio-lab-yt-notes';
const CHECK_KEY = 'folio-lab-yt-check';
const DEFAULT_URL = 'https://www.youtube.com/watch?v=M7lc1UVf-VE&t=30';
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

export function boot(mode) {
  initPage();
  const makeDriver = mode === 'B' ? driverB : driverA;
  const st = {
    video: null, driver: null,
    currentTime: null, duration: null, playerState: null, playbackRate: null, title: '', author: '',
    timeAt: 0,            // performance.now() when currentTime was last reported
    lastMsgAt: 0, msgTimes: [], total: 0,
    error: null, log: [], flags: [], playStartedAt: null, prev: null,
  };
  window.ytLab = { st, parseYouTube, parseTime, fmtClock, errorText };

  // reported time is a snapshot; while playing, estimate the time now from it (what an app would show)
  const estimate = () => st.currentTime == null ? null
    : st.playerState === 1 ? st.currentTime + (performance.now() - st.timeAt) / 1000 * (st.playbackRate || 1) : st.currentTime;
  st.estimate = estimate;

  const input = $('#yt-url'), parsed = $('#yt-parsed');
  const fromQuery = new URLSearchParams(location.search).get('v');
  input.value = fromQuery || DEFAULT_URL;
  const showParsed = () => {
    const p = parseYouTube(input.value);
    parsed.textContent = p ? `ID: ${p.id} · sākums: ${p.start ? `${p.start} s (${fmtClock(p.start)})` : '0'}` : 'Saiti nevar atpazīt';
    parsed.classList.toggle('bad', !p);
    const other = $('#other-mode');
    other.href = `${other.getAttribute('href').split('?')[0]}?v=${encodeURIComponent(input.value.trim())}`;
    return p;
  };
  input.addEventListener('input', showParsed);
  $('#yt-paste').onclick = async () => {
    try {
      const t = await navigator.clipboard.readText();
      if (!t?.trim()) throw new Error('tukšs');
      input.value = t.trim();
      if (showParsed()) open(); else toast('Starpliktuvē nav YouTube saites');
    } catch {
      input.focus(); input.select();
      toast('Ielīmē saiti laukā pats (turi pirkstu → Ielīmēt)', 3500);
    }
  };
  $('#yt-open').onclick = () => { if (showParsed()) open(); else toast('Saiti nevar atpazīt'); };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') $('#yt-open').click(); });

  // ---------------------------------------------------------------- log + ad awareness
  const logEl = $('#yt-log');
  const stamp = () => (performance.now() / 1000).toFixed(2).padStart(8);
  const pushLog = line => { st.log.push(`${stamp()}  ${line}`); if (st.log.length > 30) st.log.shift(); };
  const flag = line => { st.flags.push(`${stamp()}  ${line}`); if (st.flags.length > 30) st.flags.shift(); pushLog('⚠ ' + line); };
  const brief = d => {
    const i = d.info;
    if (i && typeof i === 'object') {
      const keys = ['currentTime', 'duration', 'playerState', 'playbackRate'].filter(k => k in i).map(k => `${k}=${typeof i[k] === 'number' ? +i[k].toFixed(2) : i[k]}`);
      if (i.videoData) keys.push(`title="${(i.videoData.title || '').slice(0, 30)}"`);
      const rest = Object.keys(i).length - keys.length;
      return `${d.event} ${keys.join(' ')}${rest > 0 ? ` (+${rest} lauki)` : ''}`;
    }
    return `${d.event ?? '?'}${i !== undefined ? ' ' + JSON.stringify(i) : ''}${d.func ? ' ' + d.func : ''}`;
  };

  // watch the first 30 s of playback: duration changing, time jumping or stalling are typical of an ad
  const watchAd = () => {
    const now = performance.now();
    const cur = { t: st.currentTime, d: st.duration, at: now, state: st.playerState };
    const p = st.prev;
    st.prev = cur;
    if (!p || st.playStartedAt == null || now - st.playStartedAt > 30000) return;
    if (p.d && cur.d && Math.abs(cur.d - p.d) > 1) flag(`ilgums mainījās ${fmtClock(p.d)} → ${fmtClock(cur.d)} (reklāma?)`);
    if (p.t != null && cur.t != null && p.state === 1 && cur.state === 1) {
      const expected = p.t + (now - p.at) / 1000 * (st.playbackRate || 1);
      if (cur.t < p.t - 1) flag(`laiks atlēca atpakaļ ${fmtClock(p.t)} → ${fmtClock(cur.t)}`);
      else if (cur.t - expected > 2) flag(`laiks aizlēca uz priekšu ${fmtClock(p.t)} → ${fmtClock(cur.t)}`);
    }
  };
  let stallSince = null;

  // ---------------------------------------------------------------- driver callbacks
  const on = {
    raw(d) {
      const now = performance.now();
      st.total++; st.lastMsgAt = now; st.msgTimes.push(now);
      pushLog(brief(d));
    },
    info(p) {
      if ('currentTime' in p && p.currentTime != null) {
        if (p.currentTime !== st.currentTime || st.playerState !== 1) stallSince = null;
        st.timeAt = performance.now();
      }
      for (const [k, v] of Object.entries(p)) if (v !== undefined && v !== null && v !== '') st[k] = v;
      if ('currentTime' in p || 'duration' in p) watchAd();
    },
    event(name, v) {
      if (name === 'ready') { pushLog('— atskaņotājs gatavs'); document.body.dataset.ytReady = '1'; }
      if (name === 'state') {
        if (v === 1 && st.playStartedAt == null) st.playStartedAt = performance.now();
        $('#yt-play').textContent = v === 1 || v === 3 ? 'Pauze' : 'Atskaņot';
      }
      if (name === 'error') {
        st.error = v;
        const text = typeof v === 'number' ? errorText(v) : String(v);
        $('#yt-error').textContent = text;
        $('#yt-error').hidden = false;
        pushLog('✖ kļūda ' + text);
      }
    },
  };

  function open() {
    const p = parseYouTube(input.value);
    if (!p) return;
    st.driver?.destroy();
    Object.assign(st, { video: p, currentTime: null, duration: null, playerState: null, playbackRate: null, title: '', author: '',
      error: null, playStartedAt: null, prev: null, timeAt: 0, lastMsgAt: 0, msgTimes: [], total: 0 });
    st.log.length = 0; st.flags.length = 0;
    delete document.body.dataset.ytReady;
    $('#yt-error').hidden = true;
    $('#yt-meta-player').textContent = '—'; $('#yt-meta-oembed').textContent = '—';
    const thumb = $('#yt-thumb');
    thumb.hidden = false;
    thumb.onerror = () => { thumb.hidden = true; $('#yt-thumb-err').hidden = false; };
    thumb.onload = () => { $('#yt-thumb-err').hidden = true; };
    thumb.src = `https://i.ytimg.com/vi/${p.id}/hqdefault.jpg`;
    st.driver = makeDriver($('#yt-player'), p, on);
    renderNotes();
    pushLog(`— atver ${p.id} (režīms ${mode}, sākums ${p.start} s)`);
  }

  // ---------------------------------------------------------------- readout
  const out = id => $('#ro-' + id);
  const tick = () => {
    const now = performance.now();
    while (st.msgTimes.length && now - st.msgTimes[0] > 1000) st.msgTimes.shift();
    // stall: playing, but the reported time has not changed for > 2 s (only in the first 30 s)
    if (st.playerState === 1 && st.currentTime != null && st.playStartedAt != null && now - st.playStartedAt < 30000) {
      if (stallSince == null) stallSince = st.timeAt;
      if (now - stallSince > 2000 && !st.stallFlagged) { st.stallFlagged = true; flag(`laiks stāv pie ${fmtClock(st.currentTime)} > 2 s, lai gan stāvoklis „atskaņo”`); }
    } else st.stallFlagged = false;
    out('time').textContent = fmtClock(estimate());
    out('reported').textContent = st.currentTime == null ? '—' : `${fmtClock(st.currentTime)} (pirms ${st.timeAt ? ((now - st.timeAt) / 1000).toFixed(1) : '—'} s)`;
    out('duration').textContent = fmtClock(st.duration);
    out('state').textContent = st.playerState == null ? '—' : `${STATES[st.playerState] ?? '?'} (${st.playerState})`;
    out('rate').textContent = st.playbackRate == null ? '—' : fmtRate(st.playbackRate) + '×';
    out('title').textContent = st.title || '—';
    out('author').textContent = st.author || '—';
    out('mps').textContent = `${st.msgTimes.length} /s (kopā ${st.total})`;
    out('since').textContent = st.lastMsgAt ? `${((now - st.lastMsgAt) / 1000).toFixed(1)} s` : '—';
    out('error').textContent = st.error == null ? '—' : (typeof st.error === 'number' ? errorText(st.error) : st.error);
    for (const b of document.querySelectorAll('[data-rate]')) b.classList.toggle('on', +b.dataset.rate === st.playbackRate);
    if (logEl.parentElement.open) logEl.textContent = st.log.join('\n') || '(vēl nav notikumu)';
    $('#yt-flags').textContent = st.flags.length ? `Pazīmes: ${st.flags.length} (skat. žurnālu)` : 'Pazīmes: nav';
  };
  setInterval(tick, 100);
  $('#yt-log-box').addEventListener('toggle', tick);

  // ---------------------------------------------------------------- controls
  const d = () => st.driver;
  $('#yt-play').onclick = () => (st.playerState === 1 || st.playerState === 3 ? d()?.pause() : d()?.play());
  $('#yt-back').onclick = () => d()?.seek((estimate() ?? 0) - 15);
  $('#yt-fwd').onclick = () => d()?.seek((estimate() ?? 0) + 30);
  $('#yt-start').onclick = () => d()?.seek(st.video?.start ?? 0);
  for (const b of document.querySelectorAll('[data-rate]')) b.onclick = () => d()?.setRate(+b.dataset.rate);

  // ---------------------------------------------------------------- notes
  const notesEl = $('#yt-notes');
  const allNotes = () => load(NOTES_KEY, []);
  function renderNotes() {
    const list = allNotes().filter(n => n.video === st.video?.id).sort((a, b) => a.t - b.t);
    notesEl.replaceChildren(...list.map(n => {
      const li = document.createElement('li');
      li.dataset.note = n.at;
      const diff = n.after != null && n.tap != null ? ` · starpība ${(n.after - n.tap).toFixed(1)} s` : '';
      li.innerHTML = `<span class="note-time">${esc(fmtClock(n.t))}</span><span class="grow">${esc(n.text) || '<i class="muted">(bez teksta)</i>'}
        <span class="muted note-meta">piesitot ${esc(fmtClock(n.tap))} (aprēķins ${esc(fmtClock(n.tapEst))}) · 1 s pēc pauzes ${esc(fmtClock(n.after))}${esc(diff)} · ${esc(n.mode)}</span></span>
        <button type="button" class="danger" data-del aria-label="Dzēst piezīmi">✕</button>`;
      li.onclick = e => {
        if (e.target.closest('[data-del]')) { save(NOTES_KEY, allNotes().filter(x => x.at !== n.at)); renderNotes(); return; }
        d()?.seek(n.t); d()?.play();
      };
      return li;
    }));
    $('#yt-notes-empty').hidden = list.length > 0;
  }
  $('#yt-note').onclick = async () => {
    if (!st.video) return;
    const tap = st.currentTime, tapEst = estimate();
    const wasPlaying = st.playerState === 1 || st.playerState === 3;
    d()?.pause();
    const note = { video: st.video.id, tap, tapEst, after: null, mode, at: Date.now() };
    const after = new Promise(r => setTimeout(() => { note.after = st.currentTime; r(); }, 1000));
    const text = await openSheet({ title: `Piezīme ${fmtClock(tapEst)}`, placeholder: 'Ko gribi atcerēties šajā vietā?' });
    await after;
    note.t = note.after ?? tapEst ?? tap ?? 0;
    if (text !== null) {
      note.text = text.trim();
      save(NOTES_KEY, [...allNotes(), note]);
      renderNotes();
      toast(`Saglabāts ${fmtClock(note.t)}`);
    }
    if (wasPlaying || text !== null) d()?.play();
  };

  // ---------------------------------------------------------------- metadata
  $('#yt-meta-btn-player').onclick = () => {
    $('#yt-meta-player').textContent = st.title ? `${st.title} — ${st.author || '?'}` : 'Atskaņotājs vēl nav ziņojis nosaukumu';
  };
  $('#yt-meta-btn-oembed').onclick = async () => {
    const el = $('#yt-meta-oembed');
    if (!st.video) return;
    el.textContent = 'Ielādē…';
    const url = `https://www.youtube.com/oembed?url=${encodeURIComponent('https://www.youtube.com/watch?v=' + st.video.id)}&format=json`;
    const t0 = performance.now();
    try {
      const r = await fetch(url, { credentials: 'omit', referrerPolicy: 'strict-origin-when-cross-origin' });
      if (!r.ok) throw new Error(`HTTP ${r.status}${r.status === 401 || r.status === 403 ? ' (iegulšana aizliegta vai privāts video)' : ''}`);
      const j = await r.json();
      el.textContent = j.title ? `${j.title} — ${j.author_name ?? '?'} (${Math.round(performance.now() - t0)} ms)` : `Atbildē nav nosaukuma: ${JSON.stringify(j).slice(0, 120)}`;
    } catch (e) {
      el.textContent = `Kļūda: ${e.name}: ${e.message} (CORS vai CSP – skat. konsoli)`;
    }
  };

  // ---------------------------------------------------------------- log copy
  $('#yt-copy').onclick = async () => {
    const text = [
      `Folio YouTube prototips, režīms ${mode}, ${new Date().toISOString()}`,
      `UA: ${navigator.userAgent}`,
      `Video: ${st.video?.id} sākums ${st.video?.start}`,
      `Laiks ${fmtClock(estimate())}, ziņotais ${fmtClock(st.currentTime)}, ilgums ${fmtClock(st.duration)}, stāvoklis ${st.playerState}, ātrums ${st.playbackRate}`,
      `Nosaukums: ${st.title} — ${st.author}`,
      `Ziņojumi kopā: ${st.total}, kļūda: ${st.error ?? '—'}`,
      '', 'Pazīmes (reklāma?):', ...(st.flags.length ? st.flags : ['nav']),
      '', 'Pēdējie 30 notikumi:', ...st.log,
    ].join('\n');
    toast(await copyText(text) ? 'Žurnāls nokopēts' : 'Neizdevās nokopēt');
  };

  // ---------------------------------------------------------------- checklist (kept per device)
  const checks = load(CHECK_KEY, {});
  for (const c of document.querySelectorAll('#yt-check input[type=checkbox]')) {
    c.checked = !!checks[mode + c.value];
    c.onchange = () => { checks[mode + c.value] = c.checked; save(CHECK_KEY, checks); };
  }

  showParsed();
  open();
}

const pageMode = document.body?.dataset.mode;
if (pageMode === 'A' || pageMode === 'B') boot(pageMode);
