import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { LightStrand } from "@/components/season/LightStrand";
import { PineGarland } from "@/components/season/PineGarland";
import { buildGarlandScene, WIDTH_BUCKET } from "@/lib/season/garland-scene";
import { HAS_MAC_WINDOW_CONTROLS } from "@/lib/mac-window-controls";

/** Room for the bows, the lowest swag of the lights and the bulbs hanging from it. */
const GARLAND_HEIGHT = 56;
/**
 * The garland is drawn at this fraction of its design size: a slim trim along
 * the top edge rather than a banner over the header.
 */
const GARLAND_SCALE = 0.6;
/** Height (px) the garland takes on screen. */
const GARLAND_SCREEN_HEIGHT = Math.ceil(GARLAND_HEIGHT * GARLAND_SCALE);

/**
 * Festive garlands hung across the top edge of the window: a classic pine
 * garland with baubles and ribbon bows, and a string of lights draped over it.
 * Purely decorative (`aria-hidden`, `pointer-events: none`); colours are fixed
 * palette values so it reads on every theme, light and dark. On macOS the
 * garlands start right of the traffic lights. The bulbs twinkle through CSS
 * animations, so the global `html[data-animations="off"]` kill-switch freezes
 * them.
 */
export function SeasonGarland(): ReactElement {
  const hostRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const update = (): void => setWidth(el.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return (): void => observer.disconnect();
  }, []);

  // The scene is laid out at design size over the scaled-up width, then the SVG
  // viewBox shrinks it back: every needle, bauble and bulb scales together.
  const designWidth = width / GARLAND_SCALE;
  // The geometry is built per 16 px bucket: resize inside one and nothing moves,
  // so only a bucket change rebuilds the scene (and re-renders both strands).
  const bucket = width > 0 ? Math.ceil(designWidth / WIDTH_BUCKET) : 0;
  const scene = useMemo(
    () =>
      bucket > 0
        ? buildGarlandScene(bucket * WIDTH_BUCKET, HAS_MAC_WINDOW_CONTROLS, GARLAND_SCALE)
        : null,
    [bucket],
  );

  return (
    <div
      ref={hostRef}
      className="season-garland"
      aria-hidden="true"
      style={{ left: HAS_MAC_WINDOW_CONTROLS ? 84 : 0, height: GARLAND_SCREEN_HEIGHT }}
    >
      {scene && (
        <svg
          width={width}
          height={GARLAND_SCREEN_HEIGHT}
          viewBox={`0 0 ${designWidth} ${GARLAND_SCREEN_HEIGHT / GARLAND_SCALE}`}
        >
          <PineGarland scene={scene.pine} />
          <LightStrand scene={scene.lights} />
        </svg>
      )}
    </div>
  );
}
