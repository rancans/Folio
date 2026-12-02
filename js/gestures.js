// Tap / swipe detection for the reader, without relying on `click`.
// iOS Safari does not dispatch `click` for taps on non-interactive elements when the listener sits on
// document/body (event delegation), which is why page turning by tap failed in the epub.js iframe.
// Touch events are used for touch, mouse events for desktop (ignored right after a touch, because
// browsers emulate mouse events after touchend).
//
// Distances use screenX/screenY: foliate's paginator scrolls the iframe under the finger during a
// drag, so clientX inside the iframe stays almost constant while the finger moves.
const TAP_MAX_MOVE = 12;     // px
const TAP_MAX_MS = 500;      // longer = long press (text selection), not a tap
const SWIPE_MIN = 40;        // px horizontal
const SWIPE_MAX_MS = 1000;

export function attachGestures(target, { getOffsetX = () => 0, getSelection, onTap, onSwipe } = {}) {
  let s = null;
  let lastTouch = 0;
  const hasSel = () => { const sel = getSelection?.(); return !!sel && !sel.isCollapsed && String(sel).trim() !== ''; };

  // durations use the events' own timestamps (when the input happened), not the time the handler ran: under a
  // long layout task the touchend handler can run late, and a quick tap must not count as a long press.
  const begin = (x, sx, sy, ts, y) => { s = { x, y, sx, sy, t: ts, sel: hasSel() }; };
  const finish = (x, sx, sy, ts, y) => {
    if (!s) return;
    const st = s; s = null;
    const dx = sx - st.sx, dy = sy - st.sy, dt = ts - st.t;
    // a tap that ends (dismisses) a selection, or a gesture that created one, is not a page turn
    if (st.sel || hasSel()) return;
    if (onSwipe && Math.abs(dx) >= SWIPE_MIN && Math.abs(dx) > 1.5 * Math.abs(dy) && dt < SWIPE_MAX_MS) {
      onSwipe(dx < 0 ? 'next' : 'prev');
      return;
    }
    if (Math.abs(dx) < TAP_MAX_MOVE && Math.abs(dy) < TAP_MAX_MOVE && dt < TAP_MAX_MS) onTap?.(x + getOffsetX(), { x, y });
  };

  target.addEventListener('touchstart', e => {
    lastTouch = Date.now();
    if (e.touches.length !== 1) { s = null; return; }
    const t = e.touches[0];
    begin(t.clientX, t.screenX, t.screenY, e.timeStamp, t.clientY);
  }, { passive: true });
  target.addEventListener('touchend', e => {
    lastTouch = Date.now();
    if (e.touches.length) { s = null; return; }
    const t = e.changedTouches[0];
    if (t) finish(t.clientX, t.screenX, t.screenY, e.timeStamp, t.clientY);
  }, { passive: true });
  target.addEventListener('touchcancel', () => { s = null; lastTouch = Date.now(); }, { passive: true });

  target.addEventListener('mousedown', e => {
    if (e.button !== 0 || Date.now() - lastTouch < 1000) return;
    begin(e.clientX, e.screenX, e.screenY, e.timeStamp, e.clientY);
  });
  target.addEventListener('mouseup', e => {
    if (e.button !== 0 || Date.now() - lastTouch < 1000) return;
    finish(e.clientX, e.screenX, e.screenY, e.timeStamp, e.clientY);
  });
}
