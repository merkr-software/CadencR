import { useEffect, useMemo, useRef } from "react";
import { animationsDisabled } from "@/lib/animations/animations-disabled";
import type { ThemeHalo } from "@/lib/themes/chrome";
import {
  createLavaBodies,
  LAVA_TRAVEL_RATIO,
  lavaBounds,
  resizeLavaBodies,
  stepLava,
  type LavaBody,
} from "@/lib/themes/halo-lava";

/**
 * The one place in the ambient layer that runs JavaScript per frame.
 *
 * The other motions are CSS: `circular` turns a box, `glow` pulses an opacity,
 * and both are compositor work the browser schedules for us. Blobs that slide
 * around each other cannot be a keyframe, so `lava` simulates and writes a
 * `transform` per halo — the cheapest property to write, and the only one that
 * does not force layout.
 *
 * Four things keep the cost bounded:
 *
 * - **20 steps a second, not 60.** The blobs are 60–70vw soft fields moving at
 *   a few `vw` per second; 20Hz is indistinguishable from 60Hz at that speed
 *   and a third of the writes. A frame that ran no step writes nothing.
 * - **The loop stops, it does not idle.** While `data-ambient-paused` is set
 *   (window hidden or unfocused) or the motion kill-switch is on, no frame is
 *   requested at all; a `MutationObserver` on `<html>` restarts it. A loop that
 *   kept waking every vsync to check would defeat the point of the pause.
 * - **No React state.** The loop writes `style.transform` on the nodes it
 *   captured; a per-frame `setState` would re-render the whole layer tree.
 * - **Seeded once per composition.** The simulation starts from the theme's own
 *   layout, so switching the motion on does not teleport the field, and it is
 *   re-seeded only when that layout changes — not when the duration changes,
 *   which would snap every blob back to its start. A viewport change scales the
 *   running positions instead of re-seeding, so a resize does not jump either.
 */
export function useLavaMotion(
  containerRef: React.RefObject<HTMLDivElement | null>,
  halos: ThemeHalo[],
  /** Seconds for one full top-to-bottom traverse of the play area, or `null`
   *  when the field is not lava. */
  traverseSeconds: number | null,
): void {
  // Read through refs so a duration change lands on the next tick without
  // restarting the simulation and losing where the blobs are.
  const traverseRef = useRef(traverseSeconds ?? 0);
  const halosRef = useRef(halos);
  useEffect(() => {
    if (traverseSeconds !== null) traverseRef.current = traverseSeconds;
    halosRef.current = halos;
  }, [traverseSeconds, halos]);

  // The geometry, not the whole halo: intensity and colour change the array on
  // every slider move, and re-seeding on those would reset the motion.
  const geometryKey = useMemo(
    () => halos.map((halo) => `${halo.size}:${halo.x}:${halo.y}`).join("|"),
    [halos],
  );

  const enabled = traverseSeconds !== null && traverseSeconds > 0;

  useEffect(() => {
    if (!enabled) return;
    const container = containerRef.current;
    if (!container) return;
    const nodes = Array.from(container.querySelectorAll<HTMLElement>(".halo"));
    if (nodes.length === 0) return;

    let viewport = { width: window.innerWidth, height: window.innerHeight };
    let bounds = lavaBounds(viewport);
    let bodies: LavaBody[] = createLavaBodies(halosRef.current, viewport);

    const resize = (): void => {
      const previous = viewport;
      viewport = { width: window.innerWidth, height: window.innerHeight };
      bounds = lavaBounds(viewport);
      bodies = resizeLavaBodies(bodies, halosRef.current, previous, viewport);
    };
    window.addEventListener("resize", resize);

    let frame = 0;
    let observer: MutationObserver | null = null;
    let last = performance.now();
    let accumulator = 0;

    const paused = (): boolean =>
      document.documentElement.hasAttribute("data-ambient-paused") || animationsDisabled();

    const tick = (now: number): void => {
      const elapsed = Math.min((now - last) / 1000, 0.25);
      last = now;

      if (paused()) {
        // Stop requesting frames entirely, and wait for the attribute to clear.
        observer = new MutationObserver(() => {
          if (paused()) return;
          observer?.disconnect();
          observer = null;
          last = performance.now();
          frame = requestAnimationFrame(tick);
        });
        observer.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ["data-ambient-paused", "data-animations"],
        });
        return;
      }

      // One full traverse of the play area (top to bottom) per authored
      // duration, so `chrome.texture.drift` reads the same way for lava as for
      // the CSS motions: lower is faster, zero holds the blobs still.
      const pace = (2 * LAVA_TRAVEL_RATIO * viewport.height) / traverseRef.current;
      accumulator += elapsed;
      let stepped = false;
      while (accumulator >= LAVA_STEP_SECONDS) {
        stepLava(bodies, LAVA_STEP_SECONDS, bounds, pace);
        accumulator -= LAVA_STEP_SECONDS;
        stepped = true;
      }

      // Only touch the DOM on a frame that actually moved something: at 20Hz
      // against a 60Hz display, two frames in three would rewrite the same
      // string.
      if (stepped) {
        for (let index = 0; index < bodies.length; index += 1) {
          const body = bodies[index];
          const halo = halosRef.current[index];
          // The simulation is center-relative; left/top already place the
          // node at its authored anchor, so translate only the displacement.
          const x = body.x - ((halo.x - 50) / 100) * viewport.width;
          const y = body.y - ((halo.y - 50) / 100) * viewport.height;
          nodes[index].style.transform = `translate3d(${x}px, ${y}px, 0)`;
        }
      }

      frame = requestAnimationFrame(tick);
    };

    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("resize", resize);
      // Hand the halos back to their theme positions, so leaving lava mode does
      // not leave them parked wherever the simulation stopped.
      for (const node of nodes) node.style.transform = "";
    };
  }, [containerRef, enabled, geometryKey]);
}

/** Simulation tick. See the note on 20Hz above. */
const LAVA_STEP_SECONDS = 1 / 20;
