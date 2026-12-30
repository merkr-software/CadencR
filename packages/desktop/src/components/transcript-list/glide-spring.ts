/**
 * Angular frequency (1/s) of the critically damped spring that carries the
 * glide. A one-line kick from rest settles to 5% in ~220ms (ωt ≈ 4.74), the
 * duration of the app's `fade-up`.
 */
const GLIDE_OMEGA = 22;
/** Below this the glide is done: the rest is a sub-pixel the eye can't see. */
const SETTLED_PX = 0.5;
/**
 * How long the animation outlasts the glide, at rest. Chromium makes a frame of
 * the main thread on every vsync of an animation's last 40ms, to be there when
 * it ends: `TailGlide` takes it away before it gets there.
 */
const HOLD_MS = 100;
/** How far apart the curve is sampled to find where it crosses a pixel. */
const SAMPLE_MS = 1;

/** The spring at one moment: how far the rows are from their place, and how fast (px/s) they go. */
export interface Spring {
  offset: number;
  velocity: number;
}

export const AT_REST: Spring = { offset: 0, velocity: 0 };

/**
 * `spring`, `ms` later: the closed form, exact for any time. A kick only adds
 * to the offset, so it never crosses zero: the rows cannot glide past rest.
 */
export function springAt({ offset, velocity }: Spring, ms: number): Spring {
  const t = Math.max(0, ms) / 1000;
  const decay = Math.exp(-GLIDE_OMEGA * t);
  const drive = velocity + GLIDE_OMEGA * offset;
  const left = (offset + drive * t) * decay;
  if (left <= SETTLED_PX) return AT_REST;
  return { offset: left, velocity: (velocity - GLIDE_OMEGA * drive * t) * decay };
}

/** `offset`, on the device pixel it is drawn at. */
export function snapToPixel(offset: number, pixelRatio: number): number {
  return Math.round(offset * pixelRatio) / pixelRatio;
}

interface GlideKeyframes {
  /** When the spring is at rest, in ms. */
  settledAt: number;
  /** Of the animation, which then holds the rows in their place for a while. */
  duration: number;
  /** For `Element.animate`, to be played with a linear easing. */
  keyframes: { transform: string[]; offset: number[] };
}

/**
 * The rest of the glide from `spring`, as keyframes the compositor can play.
 *
 * One flat step per device pixel, each ending when the spring is half way to
 * the next: a glyph is only ever drawn on a whole pixel, so this is where the
 * text of rows translated by the exact offset shows. The compositor would blur
 * it at the fractions in between.
 *
 * A step is two keyframes, and a jump two at the same time, rather than one
 * with a `steps()` easing: WebKit runs those on the main thread.
 */
export function glideKeyframes(spring: Spring, pixelRatio: number): GlideKeyframes {
  const times = [0];
  const levels = [Math.round(spring.offset * pixelRatio)];
  const step = (time: number, level: number): void => {
    times.push(time, time);
    levels.push(levels[levels.length - 1], level);
  };
  let level = levels[0];
  let before = spring.offset * pixelRatio;
  let settledAt = 0;
  while (before > 0) {
    const pixels = springAt(spring, settledAt + SAMPLE_MS).offset * pixelRatio;
    // At rest the last fraction of a pixel is dropped at once, not glided over.
    for (; pixels > 0 && pixels < level - 0.5; level -= 1) {
      step(settledAt + (SAMPLE_MS * (before - level + 0.5)) / (before - pixels), level - 1);
    }
    before = pixels;
    settledAt += SAMPLE_MS;
  }
  step(settledAt, 0);
  const duration = settledAt + HOLD_MS;
  times.push(duration);
  levels.push(0);
  return {
    settledAt,
    duration,
    keyframes: {
      transform: levels.map((pixels) => `translateY(${pixels / pixelRatio}px)`),
      offset: times.map((time) => time / duration),
    },
  };
}
