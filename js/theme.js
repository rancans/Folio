// App-wide theme (phase 6): Auto follows prefers-color-scheme, Gaiša/Tumša override it.
// <html data-theme="light|dark"> switches the CSS tokens; the status bar colour (theme-color) follows.
// The choice is mirrored in localStorage so the first paint already has it (IndexedDB answers later).
export const THEMES = { auto: 'Auto', light: 'Gaiša', dark: 'Tumša' };
const BAR = { light: '#F2F2F7', dark: '#000000' };
const KEY = 'folio-theme';
const dark = matchMedia('(prefers-color-scheme: dark)');

let mode = 'auto';
export const current = () => mode;
/** 'light' | 'dark' actually shown */
export const effective = () => (mode === 'auto' ? (dark.matches ? 'dark' : 'light') : mode);

export function applyTheme(m) {
  mode = THEMES[m] ? m : 'auto';
  const root = document.documentElement;
  if (mode === 'auto') delete root.dataset.theme; else root.dataset.theme = mode;
  // two media-bound metas in index.html; a manual choice sets both to its colour
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    const scheme = /dark/.test(meta.media) ? 'dark' : 'light';
    meta.content = BAR[mode === 'auto' ? scheme : mode];
  }
  try { localStorage.setItem(KEY, mode); } catch {}
  return mode;
}

/** synchronous first guess from localStorage, then the stored setting */
export async function initTheme(settings) {
  let early = 'auto';
  try { early = localStorage.getItem(KEY) || 'auto'; } catch {}
  applyTheme(early);
  try { const stored = await settings.get('appTheme'); if (stored !== early) applyTheme(stored); } catch (e) { console.warn('theme', e); }
}
