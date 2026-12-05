import { useEffect, useRef } from "react";
import { animationsDisabled } from "@/lib/animations/animations-disabled";
import type { ThemeHalo } from "@/lib/themes/chrome";
import {
  createLavaBodies,
  lavaBounds,
  resizeLavaBodies,
  stepLava,
  type LavaBody,
} from "@/lib/themes/halo-lava";

interface LavaHalo {
  halo: ThemeHalo;
  drift: number;
}

/**
 * Keep the simulation and its transforms for the current lava composition.
 * A zero duration pauses the existing field. Switching modes or changing the
 * authored geometry hands the halos back to their authored positions.
 */
export function useLavaMotion(
  containerRef: React.RefObject<HTMLDivElement | null>,
  layers: LavaHalo[],
  traverseSeconds: number | null,
): void {
  const motionRef = useRef<ReturnType<typeof createLavaMotion> | null>(null);
  const geometryKey = layers.map(({ halo }) => `${halo.size}:${halo.x}:${halo.y}`).join("|");
  const isLava = traverseSeconds !== null;

  useEffect(() => {
    const container = containerRef.current;
    if (!isLava || !container) return;

    const motion = createLavaMotion(container);
    motionRef.current = motion;
    return () => {
      motion.dispose();
      motionRef.current = null;
    };
  }, [containerRef, isLava, geometryKey]);

  useEffect(() => {
    motionRef.current?.update(layers, traverseSeconds ?? 0);
  }, [containerRef, layers, traverseSeconds]);
}

interface LavaField {
  indices: number[];
  halos: ThemeHalo[];
  bodies: LavaBody[];
}

function viewportSize(): { width: number; height: number } {
  return { width: window.innerWidth, height: window.innerHeight };
}

function createLavaMotion(container: HTMLDivElement): {
  update: (layers: LavaHalo[], seconds: number) => void;
  dispose: () => void;
} {
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(".halo"));
  let viewport = viewportSize();
  let bounds = lavaBounds(viewport);
  let field: LavaField = { indices: [], halos: [], bodies: [] };
  let duration = 0;

  const paint = (): void => {
    field.indices.forEach((index, slot) => {
      const { x, y } = field.bodies[slot];
      const halo = field.halos[slot];
      // The node is already anchored via left/top. Apply only the displacement.
      const dx = x - ((halo.x - 50) / 100) * viewport.width;
      const dy = y - ((halo.y - 50) / 100) * viewport.height;
      nodes[index].style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    });
  };

  const resize = (): void => {
    const previous = viewport;
    viewport = viewportSize();
    bounds = lavaBounds(viewport);
    resizeLavaBodies(field.bodies, field.halos, previous, viewport);
    paint();
  };
  window.addEventListener("resize", resize);

  const loop = createLavaLoop((steps) => {
    const pace = (2 * bounds.halfHeight) / duration;
    for (let step = 0; step < steps; step += 1) {
      stepLava(field.bodies, LAVA_STEP_SECONDS, bounds, pace);
    }
    paint();
  });

  return {
    update(layers, seconds) {
      duration = seconds;
      if (seconds > 0) field = selectMovingHalos(field, layers, nodes, viewport);
      loop.setRunning(seconds > 0 && field.bodies.length > 0);
    },
    dispose() {
      loop.dispose();
      window.removeEventListener("resize", resize);
      for (const index of field.indices) nodes[index].style.transform = "";
    },
  };
}

function selectMovingHalos(
  field: LavaField,
  layers: LavaHalo[],
  nodes: HTMLElement[],
  viewport: ReturnType<typeof viewportSize>,
): LavaField {
  const moving = layers.flatMap((layer, index) => (layer.drift > 0 ? [index] : []));
  if (
    moving.length === field.indices.length &&
    moving.every((index, i) => index === field.indices[i])
  ) {
    return field;
  }

  // Retain bodies still in motion when a shared duration overrides legacy ones.
  const previous = new Map(field.indices.map((index, i) => [index, field.bodies[i]]));
  for (const index of field.indices) {
    if (!moving.includes(index)) nodes[index].style.transform = "";
  }

  const halos = layers.map(({ halo }) => halo);
  const seeds = createLavaBodies(halos, viewport);
  return {
    indices: moving,
    halos: moving.map((index) => halos[index]),
    bodies: moving.map((index) => previous.get(index) ?? seeds[index]),
  };
}

/** Step at 20 Hz, painting once per frame and only if at least one step ran. */
const LAVA_STEP_SECONDS = 1 / 20;

function createLavaLoop(advance: (steps: number) => void): {
  setRunning: (running: boolean) => void;
  dispose: () => void;
} {
  const root = document.documentElement;
  let running = false;
  let frame: number | null = null;
  let last = 0;
  let accumulator = 0;

  const canRun = (): boolean =>
    running && !root.hasAttribute("data-ambient-paused") && !animationsDisabled();

  const tick = (now: number): void => {
    frame = null;
    if (!canRun()) return;

    accumulator += Math.min((now - last) / 1000, 0.25);
    last = now;
    const steps = Math.floor(accumulator / LAVA_STEP_SECONDS);
    accumulator -= steps * LAVA_STEP_SECONDS;
    if (steps > 0) advance(steps);
    frame = requestAnimationFrame(tick);
  };

  const sync = (): void => {
    if (canRun()) {
      if (frame !== null) return;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    } else if (frame !== null) {
      cancelAnimationFrame(frame);
      frame = null;
    }
  };

  // A paused field stays idle until visibility or the animation setting changes.
  const observer = new MutationObserver(sync);
  observer.observe(root, {
    attributes: true,
    attributeFilter: ["data-ambient-paused", "data-animations"],
  });

  return {
    setRunning(enabled) {
      running = enabled;
      sync();
    },
    dispose() {
      observer.disconnect();
      running = false;
      sync();
    },
  };
}
