// Shared UI helpers: bottom sheet, toast, formatting, clipboard, SW registration.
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

let toastTimer;
export function toast(msg, ms = 2200) {
  let el = $('.toast');
  if (!el) { el = document.createElement('div'); el.className = 'toast'; document.body.append(el); }
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

/**
 * Bottom sheet with a textarea. Resolves with the entered text, or null if cancelled.
 */
export function openSheet({ title = 'Piezīme', quote = '', text = '', placeholder = 'Tava piezīme…' } = {}) {
  let back = $('#sheet-backdrop'), sheet = $('#sheet');
  if (!sheet) {
    back = document.createElement('div'); back.id = 'sheet-backdrop'; back.className = 'sheet-backdrop';
    sheet = document.createElement('div'); sheet.id = 'sheet'; sheet.className = 'sheet';
    sheet.setAttribute('role', 'dialog');
    sheet.innerHTML = `<div class="grab"></div><h3></h3><blockquote hidden></blockquote>
      <textarea id="sheet-text"></textarea>
      <div class="row"><button id="sheet-cancel" type="button">Atcelt</button><span class="grow"></span>
      <button id="sheet-save" class="primary" type="button">Saglabāt</button></div>`;
    document.body.append(back, sheet);
  }
  sheet.querySelector('h3').textContent = title;
  const bq = sheet.querySelector('blockquote');
  bq.hidden = !quote; bq.textContent = quote;
  const ta = sheet.querySelector('textarea');
  ta.value = text; ta.placeholder = placeholder;
  back.classList.add('open'); sheet.classList.add('open');
  setTimeout(() => ta.focus(), 50);
  return new Promise(resolve => {
    const done = v => {
      back.classList.remove('open'); sheet.classList.remove('open');
      $('#sheet-save').onclick = $('#sheet-cancel').onclick = back.onclick = null;
      if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
      ta.blur();
      resolve(v);
    };
    $('#sheet-save').onclick = () => done(ta.value);
    $('#sheet-cancel').onclick = () => done(null);
    back.onclick = () => done(null);
  });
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
 * Confirmation sheet. options: {title, text, confirm, danger, check: {label, checked}}
 * Resolves {ok, checked} (ok=false when cancelled).
 */
export function confirmSheet({ title, text = '', confirm = 'Labi', danger = false, check = null }) {
  const back = document.createElement('div'); back.className = 'sheet-backdrop open';
  const sheet = document.createElement('div'); sheet.className = 'sheet'; sheet.id = 'confirm-sheet';
  sheet.setAttribute('role', 'alertdialog'); sheet.setAttribute('aria-label', title);
  sheet.innerHTML = `<div class="grab"></div><h3>${esc(title)}</h3>${text ? `<p class="muted">${esc(text)}</p>` : ''}
    ${check ? `<label class="check-row"><input type="checkbox" id="confirm-check" ${check.checked ? 'checked' : ''}><span>${esc(check.label)}</span></label>` : ''}
    <div class="sheet-actions"><button type="button" class="${danger ? 'danger-fill' : 'primary'}" id="confirm-ok">${esc(confirm)}</button>
    <button type="button" id="confirm-cancel">Atcelt</button></div>`;
  document.body.append(back, sheet);
  requestAnimationFrame(() => sheet.classList.add('open'));
  return new Promise(resolve => {
    const done = ok => {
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
