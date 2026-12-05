// Shared note editing UI (makets/NoteSheet.dc.html): tag chips with "+ cita", and a note sheet for book
// notes (quote + comment + tags) used by the reader and the notes screen. The audio player has its own sheet
// (time card, −10 s, preview) and uses tagChips() from here.
import { $, esc, confirmSheet } from './ui.js';
import { settings } from './db.js';
import * as drafts from './drafts.js';

export const DEFAULT_TAGS = ['ideja', 'citāts', 'darbam'];
const mic = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3"/></svg>';
export const dictationHint = `<div class="dictation">${mic}Ierunā ar tastatūras mikrofonu, saprot latviski</div>`;

const cleanTag = s => s.trim().replace(/^#+/, '').replace(/\s+/g, '-').slice(0, 40);
export const knownTags = async () => [...new Set([...DEFAULT_TAGS, ...((await settings.get('noteTags')) ?? [])])];

/**
 * Tag chips in `box`: the default + custom tags, toggled by tapping; "+ cita" turns into an input (Enter adds,
 * the tag is remembered in settings `noteTags`). Returns { tags: Set, render(), commitPending() }.
 * onChange() is called after every toggle or added tag (drafts).
 */
export function tagChips(box, initial = [], onChange = () => {}) {
  const tags = new Set(initial);
  let alive = true;
  async function render() {
    const list = await knownTags();
    for (const t of tags) if (!list.includes(t)) list.push(t);
    box.innerHTML = list.map(t => `<button type="button" class="chip" data-tag="${esc(t)}" aria-pressed="${tags.has(t)}">#${esc(t)}</button>`).join('') +
      '<button type="button" class="chip tag-add">+ cita</button>';
  }
  async function add(raw) {
    const t = cleanTag(raw);
    if (!t) return;
    tags.add(t);
    const custom = (await settings.get('noteTags')) ?? [];
    if (!DEFAULT_TAGS.includes(t) && !custom.includes(t)) await settings.set('noteTags', [...custom, t]);
  }
  box.onclick = e => {
    const c = e.target.closest('[data-tag]');
    if (c) { const t = c.dataset.tag; tags.has(t) ? tags.delete(t) : tags.add(t); c.setAttribute('aria-pressed', String(tags.has(t))); onChange(); return; }
    const addBtn = e.target.closest('.tag-add');
    if (!addBtn) return;
    const input = document.createElement('input');
    input.type = 'text'; input.className = 'chip-input tag-input'; input.placeholder = 'birka';
    input.setAttribute('aria-label', 'Jauna birka'); input.autocapitalize = 'off';
    addBtn.replaceWith(input); input.focus();
    let done = false;
    const commit = async () => { if (done) return; done = true; await add(input.value); onChange(); if (alive) await render(); };
    input.onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); commit(); } if (ev.key === 'Escape') { done = true; render(); } };
    input.onblur = () => commit();
  };
  return {
    tags, render,
    /** a tag typed but not yet confirmed counts too (Saglabāt pressed while the input is open) */
    async commitPending() {
      const input = box.querySelector('.tag-input');
      if (input?.value.trim()) { input.onblur = null; await add(input.value); }
    },
    destroy() { alive = false; },
  };
}

/** a "don't lose it" nudge: the sheet shakes instead of closing */
export function shake(sheet) {
  sheet.classList.remove('shake'); void sheet.offsetWidth; sheet.classList.add('shake');
  setTimeout(() => sheet.classList.remove('shake'), 450);
}
/** "Atcelt" on a sheet with text: resolves true when the owner discards it */
export const confirmDiscard = async () => (await confirmSheet({ title: 'Atmest piezīmi?', text: 'Ierakstītais teksts un birkas pazudīs.', confirm: 'Atmest', cancel: 'Turpināt rakstīt', danger: true })).ok;

/**
 * Book note sheet: quote (read only), comment, tags; "Dzēst piezīmi" when editing an existing note.
 * Resolves { comment, tags } on save, { delete: true } on delete, null on cancel.
 * draft: {key, …fields} keeps what is typed (js/drafts.js) until it is saved or discarded; baseline = the content
 * before any typing (a reopened draft starts from its text but is compared with the original).
 * While the content differs from the baseline, the backdrop and Esc do not close the sheet and "Atcelt" asks first.
 */
export function noteSheet({ title = 'Jauna piezīme', quote = '', where = '', comment = '', tags = [], canDelete = false, draft = null, baseline = null } = {}) {
  const base = baseline ?? { comment, tags };
  const back = document.createElement('div'); back.className = 'sheet-backdrop open'; back.id = 'note-backdrop';
  const sheet = document.createElement('div'); sheet.className = 'sheet note-sheet book-note'; sheet.id = 'book-note-sheet';
  sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-label', title);
  sheet.innerHTML = `<div class="grab"></div>
    <div class="sheet-head"><button type="button" class="link-btn" id="bn-cancel">Atcelt</button><h3>${esc(title)}</h3><button type="button" class="link-btn strong" id="bn-save">Saglabāt</button></div>
    ${quote ? `<blockquote class="bn-quote" id="bn-quote">${esc(quote)}</blockquote>` : ''}
    ${where ? `<div class="bn-where" id="bn-where">${esc(where)}</div>` : ''}
    <label class="note-comment"><span>Komentārs</span><textarea id="bn-text" rows="4"></textarea></label>
    <div class="note-tag-edit"><span>Birkas</span><div class="chips" id="bn-tags"></div></div>
    ${dictationHint}
    ${canDelete ? '<button type="button" class="danger bn-delete" id="bn-delete">Dzēst piezīmi</button>' : ''}`;
  document.body.append(back, sheet);
  const ta = $('#bn-text', sheet);
  ta.value = comment;
  const dirty = () => ta.value.trim() !== String(base.comment ?? '').trim() || !drafts.sameTags(chips.tags, base.tags ?? []);
  const keep = () => {
    if (!draft) return;
    if (dirty()) drafts.put({ ...draft, comment: ta.value, tags: [...chips.tags], createdAt: draft.createdAt ?? new Date().toISOString() });
    else drafts.remove(draft.key);
  };
  const chips = tagChips($('#bn-tags', sheet), tags, keep);
  chips.render();
  ta.addEventListener('input', keep);
  if (draft && dirty()) keep(); // a reopened draft is kept as it is
  requestAnimationFrame(() => sheet.classList.add('open'));
  return new Promise(resolve => {
    let asking = false;
    const done = v => {
      chips.destroy();
      sheet.classList.remove('open'); back.remove();
      document.activeElement?.blur?.();
      document.removeEventListener('keydown', onKey);
      setTimeout(() => sheet.remove(), 250);
      if (draft && v !== undefined) drafts.remove(draft.key);
      resolve(v);
    };
    // backdrop / Esc: closes only when nothing would be lost
    const soft = () => { if (asking) return; if (dirty()) shake(sheet); else done(null); };
    const onKey = e => { if (e.key === 'Escape' && !asking) { e.preventDefault(); soft(); } };
    document.addEventListener('keydown', onKey);
    $('#bn-cancel', sheet).onclick = async () => {
      if (!dirty()) { done(null); return; }
      asking = true;
      const ok = await confirmDiscard();
      asking = false;
      if (ok) done(null); else ta.focus();
    };
    $('#bn-save', sheet).onclick = async () => { await chips.commitPending(); done({ comment: ta.value.trim(), tags: [...chips.tags] }); };
    if (canDelete) $('#bn-delete', sheet).onclick = () => done({ delete: true });
    let downOnBack = false;
    back.onpointerdown = () => { downOnBack = true; };
    back.onclick = () => { if (downOnBack) soft(); downOnBack = false; };
  });
}

/** Small action sheet: [{label, value, danger}] → resolves the chosen value, or null. */
export function actionSheet({ title = '', actions }) {
  const back = document.createElement('div'); back.className = 'sheet-backdrop open';
  const sheet = document.createElement('div'); sheet.className = 'sheet'; sheet.id = 'action-sheet';
  sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-label', title || 'Darbības');
  sheet.innerHTML = `<div class="grab"></div>${title ? `<h3 class="as-title">${esc(title)}</h3>` : ''}
    <div class="sheet-actions">${actions.map((a, i) => `<button type="button" data-i="${i}" class="${a.danger ? 'danger' : ''}">${esc(a.label)}</button>`).join('')}
    <button type="button" id="as-cancel">Atcelt</button></div>`;
  document.body.append(back, sheet);
  requestAnimationFrame(() => sheet.classList.add('open'));
  return new Promise(resolve => {
    const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); done(null); } };
    document.addEventListener('keydown', onKey, true);
    const done = v => { document.removeEventListener('keydown', onKey, true); sheet.classList.remove('open'); back.remove(); setTimeout(() => sheet.remove(), 250); resolve(v); };
    sheet.onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      done(b.id === 'as-cancel' ? null : actions[+b.dataset.i].value);
    };
    let downOnBack = false;
    back.onpointerdown = () => { downOnBack = true; };
    back.onclick = () => { if (downOnBack) done(null); downOnBack = false; };
  });
}
