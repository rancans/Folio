// Shared UI helpers: bottom sheet, toast, formatting, clipboard, SW registration.
import { VERSION } from '../../js/version.js';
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

export async function registerSW() {
  if (!('serviceWorker' in navigator)) return null;
  try {
    return await navigator.serviceWorker.register('../sw.js', { scope: '../' });
  } catch (e) {
    console.warn('SW register failed', e);
    return null;
  }
}

/** Header version badge + SW registration, used on every page. */
export function initPage() {
  const v = $('[data-version]');
  if (v) v.textContent = VERSION;
  registerSW();
}
