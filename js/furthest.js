// "Furthest listened position" rule (owner requirement), as pure functions so it can be tested with a
// simulated timeline.
//
// A position becomes the new furthest only after the user has listened WITHOUT INTERRUPTION for at least
// `threshold` seconds of audio, counted from the point where that listening run started. Seeks, skips, chapter
// jumps and rate changes start a new run (reset) but never move the furthest point; the furthest point only
// increases. Listening time is measured in audio seconds (not wall time), so 60 s at 2× takes 30 s.
//
// The engine calls reset() on every seek/skip/rate change and step() on every timeupdate while playing.
// step() also detects jumps it was not told about: going backwards, or advancing much faster than the
// playback rate allows for the wall time that passed (e.g. a seek the engine missed) starts a new run.

/** Start a listening run at `abs` (absolute seconds in the book) at wall time `wall` (ms). */
export const reset = (abs, wall) => ({ anchor: abs, last: abs, lastWall: wall });

/**
 * Advance the run. Returns { run, furthest } — furthest is the (possibly increased) furthest absolute position.
 * @param run       state from reset()/step()
 * @param abs       current absolute position (s)
 * @param wall      wall clock (ms)
 * @param rate      playback rate
 * @param threshold seconds of uninterrupted listening needed
 * @param furthest  current furthest absolute position (s), or null
 */
export function step(run, { abs, wall, rate = 1, threshold = 60, furthest = null }) {
  if (!run) return { run: reset(abs, wall), furthest };
  const delta = abs - run.last;
  const dWall = Math.max(0, (wall - run.lastWall) / 1000);
  const plausible = delta >= -0.5 && delta <= dWall * Math.max(rate, 0.5) * 1.5 + 2;
  if (!plausible) return { run: reset(abs, wall), furthest };
  const next = { anchor: run.anchor, last: Math.max(run.last, abs), lastWall: wall };
  if (next.last - next.anchor >= threshold && (furthest == null || next.last > furthest)) furthest = next.last;
  return { run: next, furthest };
}

/** Show "Uz tālāko vietu" only when the current position is clearly behind the furthest point. */
export const showJump = (abs, furthest, margin = 5) => furthest != null && abs < furthest - margin;
