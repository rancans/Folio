// Shared UI helpers: toast, confirmation sheet, formatting, clipboard, icons.
import { VERSION } from './version.js';
export { VERSION };

export const $ = (sel, root = document) => root.querySelector(sel);

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  sec = Math.floor(sec);
  const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60;
  return [h, m, s].map(n => String(n).padStart(2, '0')).join(':');
}

export function fmtBytes(n) {
  if (n == null || !isFinite(n)) return '?';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}

// Toasts queue (0.7.0): each one stays ≥ 2.2 s, at most 3 wait; the same text is not queued twice.
// toast(msg, ms) or toast(msg, {ms, action: {label, run}}) – an action toast (e.g. "Atsaukt") stays 5 s.
const TOAST_MIN = 2200, TOAST_QUEUE = 3;
const toastQ = [];
let toastNow = null, toastTimer = null;
function toastEl() {
  let el = $('.toast');
  if (!el) {
    el = document.createElement('div'); el.className = 'toast'; el.hidden = true;
    el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite');
    document.body.append(el);
  }
  return el;
}
function toastNext() {
  clearTimeout(toastTimer); toastTimer = null;
  const el = toastEl();
  toastNow = toastQ.shift() ?? null;
  if (!toastNow) { el.hidden = true; el.replaceChildren(); return; }
  const t = toastNow;
  const text = document.createElement('span'); text.className = 'toast-text'; text.textContent = t.msg;
  el.replaceChildren(text);
  el.classList.toggle('has-action', !!t.action);
  if (t.action) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'toast-action'; b.textContent = t.action.label;
    b.onclick = () => { if (toastNow !== t) return; toastNext(); try { t.action.run(); } catch (e) { console.warn(e); } };
    el.append(b);
  }
  el.hidden = false;
  toastTimer = setTimeout(toastNext, t.ms);
}
export function toast(msg, opts = {}) {
  if (typeof opts === 'number') opts = { ms: opts };
  const action = opts.action ?? null;
  const t = { msg, action, ms: Math.max(TOAST_MIN, opts.ms ?? (action ? 5000 : TOAST_MIN)) };
  if (!action && (toastNow?.msg === msg && !toastNow.action || toastQ.some(x => x.msg === msg && !x.action))) return t;
  toastQ.push(t);
  while (toastQ.length > TOAST_QUEUE) { const i = toastQ.findIndex(x => !x.action); toastQ.splice(i < 0 ? 0 : i, 1); } // the oldest plain one goes
  if (!toastNow) toastNext();
  return t;
}
/** hide a toast now (or drop it from the queue) */
export function dismissToast(t) {
  if (toastNow === t) toastNext();
  else { const i = toastQ.indexOf(t); if (i >= 0) toastQ.splice(i, 1); }
}

// ---------- errors the owner can act on (phase 6) ----------
/** an error with a code: 'missing' (the file is not on this device), 'nosource' (no such book) */
export class FolioError extends Error {
  constructor(code, message, extra = {}) { super(message); this.name = 'FolioError'; this.code = code; Object.assign(this, extra); }
}
export const isQuota = e => e?.name === 'QuotaExceededError' || e?.code === 'quota' || /quota|no space|disk is full/i.test(e?.message ?? '');
/** {code, title, text} in Latvian for an error */
export function describeError(e) {
  if (isQuota(e)) return { code: 'quota', title: 'Krātuve ir pilna',
    text: 'iPhone neļauj Folio saglabāt vairāk. Izdzēs kādu izlasītu grāmatu vai noklausītu audiogrāmatu (piezīmes paliek) un mēģini vēlreiz. Aizņemto vietu redz Iestatījumos.' };
  if (e?.code === 'missing' || e?.name === 'NotFoundError') return { code: 'missing', title: 'Fails nav atrasts',
    text: 'Šī faila vairs nav šajā ierīcē – iespējams, iOS to izdzēsa, jo krātuve nav pastāvīga. Pievieno to pašu failu vēlreiz: piezīmes un vieta saglabāsies.' };
  if (e?.code === 'nosource') return { code: 'nosource', title: 'Nav atrasts', text: 'Tas ir izdzēsts vai saite nav pareiza.' };
  if (e?.code === 'corrupt') return { code: 'corrupt', title: 'Failu nevar atvērt', text: 'Fails ir bojāts vai nav EPUB/audio formātā.' };
  return { code: 'error', title: 'Kaut kas nogāja greizi', text: e?.message || String(e) };
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.append(ta); ta.select(); ta.setSelectionRange(0, text.length);
    let ok = false;
    try { ok = document.execCommand('copy'); } catch {}
    ta.remove();
    return ok;
  }
}

export function isStandalone() {
  return navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
}

/**
 * Confirmation sheet. options: {title, text, confirm, cancel, danger, check: {label, checked}}
 * Resolves {ok, checked} (ok=false when cancelled).
 */
export function confirmSheet({ title, text = '', confirm = 'Labi', cancel = 'Atcelt', danger = false, check = null }) {
  const back = document.createElement('div'); back.className = 'sheet-backdrop open';
  const sheet = document.createElement('div'); sheet.className = 'sheet'; sheet.id = 'confirm-sheet';
  sheet.setAttribute('role', 'alertdialog'); sheet.setAttribute('aria-label', title);
  sheet.innerHTML = `<div class="grab"></div><h3>${esc(title)}</h3>${text ? `<p class="muted">${esc(text)}</p>` : ''}
    ${check ? `<label class="check-row"><input type="checkbox" id="confirm-check" ${check.checked ? 'checked' : ''}><span>${esc(check.label)}</span></label>` : ''}
    <div class="sheet-actions"><button type="button" class="${danger ? 'danger-fill' : 'primary'}" id="confirm-ok">${esc(confirm)}</button>
    <button type="button" id="confirm-cancel">${esc(cancel)}</button></div>`;
  document.body.append(back, sheet);
  requestAnimationFrame(() => sheet.classList.add('open'));
  return new Promise(resolve => {
    const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); done(false); } };
    document.addEventListener('keydown', onKey, true);
    const done = ok => {
      document.removeEventListener('keydown', onKey, true);
      const checked = !!sheet.querySelector('#confirm-check')?.checked;
      sheet.classList.remove('open'); back.remove();
      setTimeout(() => sheet.remove(), 250);
      resolve({ ok, checked });
    };
    sheet.querySelector('#confirm-ok').onclick = () => done(true);
    sheet.querySelector('#confirm-cancel').onclick = () => done(false);
    // only a tap that also started on the backdrop dismisses: the finger of the long press that opened the
    // sheet is released over the backdrop, and that click must not cancel it right away
    let downOnBack = false;
    back.onpointerdown = () => { downOnBack = true; };
    back.onclick = () => { if (downOnBack) done(false); downOnBack = false; };
  });
}

/** Simple inline SVG icons (stroke = currentColor). */
export const icon = {
  back: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
  down: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
  gear: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/></svg>',
  plus: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  search: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
  book: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 5h7v15H4zM13 5h7v15h-7z"/></svg>',
  headphones: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 14v-2a8 8 0 0116 0v2M4 14h3v6H4zM17 14h3v6h-3z"/></svg>',
  video: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="6" width="18" height="12" rx="3"/><path d="M10 9.5v5l4.5-2.5z" fill="currentColor"/></svg>',
  play: '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l13-7.5z"/></svg>',
  pause: '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>',
  open: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 5h7a3 3 0 013 3v12a2 2 0 00-2-2H2zM22 5h-7a3 3 0 00-3 3v12a2 2 0 012-2h8z"/></svg>',
  bookmark: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M5 4h14v16l-7-4-7 4z"/></svg>',
  pencil: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z"/></svg>',
  prevTrack: '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 5h2v14H6zM20 5v14L9 12z"/></svg>',
  nextTrack: '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16 5h2v14h-2zM4 5v14l11-7z"/></svg>',
  back15: '<svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M4 12a8 8 0 108-8H8M8 4l3-3M8 4l3 3"/></svg>',
  fwd30: '<svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M20 12a8 8 0 11-8-8h4M16 4l-3-3M16 4l-3 3"/></svg>',
};

/** "1 h 05 min" / "12 min" */
export function fmtDuration(sec) {
  if (!isFinite(sec) || sec < 0) return '';
  const m = Math.round(sec / 60), h = Math.floor(m / 60);
  return h ? `${h} h ${String(m % 60).padStart(2, '0')} min` : `${m} min`;
}
