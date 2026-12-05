import { Fragment, memo, useEffect, useMemo, useRef } from "react";
import { useLavaMotion } from "@/hooks/useLavaMotion";
import { useTheme } from "@/hooks/useTheme";
import {
  chromeOf,
  hasTexture,
  type ThemeHalo,
  type ThemeMotion,
  type ThemeTexture,
} from "@/lib/themes/chrome";

/**
 * The texture behind the app — the active theme's drifting halos, image and
 * grain, fixed at `z-index: -1` under everything.
 *
 * Every layer comes from `theme.chrome.texture` rather than from a stylesheet
 * keyed on a theme id, which is what lets a theme duplicated from Frost keep
 * its field, and any other theme describe one of its own. A theme with no
 * texture renders nothing at all: no element, no blend, no compositing.
 *
 * The one piece of JS motion gating: the animations run at the display refresh
 * rate (e.g. 120fps), which keeps the GPU compositing every vsync even when the
 * window is minimized — pure battery waste. We toggle `data-ambient-paused` on
 * <html> on visibility changes and let CSS pause the animation, so a hidden
 * window composites zero frames. An unfocused but visible window keeps moving.
 * Motion also freezes under the global motion kill-switch
 * (`html[data-animations="off"]`, which reflects OS reduced-motion).
 *
 * `lava` is the exception: blobs that slide around each other cannot be a
 * keyframe, so `useLavaMotion` simulates them and writes `transform` per halo.
 * `circular` turns the animated halos around the viewport centre.
 *
 * `aria-hidden` because it is pure decoration.
 */
export function AmbientBackground(): React.JSX.Element | null {
  const { theme } = useTheme();
  const texture = chromeOf(theme).texture;
  const painted = hasTexture(texture);

  useEffect(() => {
    if (!painted) return;
    const root = document.documentElement;
    const sync = (): void => {
      // Only a hidden window pauses the motion. An unfocused but visible
      // window keeps moving: that is exactly where an ambient background is
      // meant to be seen.
      root.toggleAttribute("data-ambient-paused", document.hidden);
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      root.removeAttribute("data-ambient-paused");
    };
  }, [painted]);

  if (!painted) return null;
  return <TextureLayers texture={texture} assets={theme.assets ?? NO_ASSETS} />;
}

/** Stable identity, so a built-in theme's layers don't re-render on every
 *  settings change that passes through `useTheme`. */
const NO_ASSETS: Record<string, string> = {};

const TextureLayers = memo(function TextureLayers({
  texture,
  assets,
}: {
  texture: ThemeTexture;
  assets: Record<string, string>;
}): React.JSX.Element {
  const { image, grain, veil } = texture;
  const imageUrl = image ? assets[image.asset] : undefined;

  return (
    <>
      <HaloField texture={texture} />

      {image && imageUrl ? (
        <div
          className="texture-image"
          aria-hidden="true"
          style={{
            backgroundImage: `url("${imageUrl}")`,
            backgroundSize: image.fit === "tile" ? `${image.scale}px` : image.fit,
            backgroundRepeat: image.fit === "tile" ? "repeat" : "no-repeat",
            opacity: image.opacity,
            mixBlendMode: image.blend,
          }}
        />
      ) : null}

      {grain ? (
        <div
          className="grain"
          aria-hidden="true"
          style={{
            backgroundColor: grain.color,
            maskImage: GRAIN_MASK,
            maskSize: `${grain.scale}px`,
            opacity: grain.opacity,
            mixBlendMode: grain.blend,
          }}
        />
      ) : null}

      {/* Rendered last so it dims the layers above the page background rather
       * than being dimmed by them. This is the tint a translucent `body` used
       * to cast, moved off `body` because a partial-alpha backdrop root stops
       * `backdrop-filter` painting entirely (see theme-frost.css). */}
      {veil ? <div className="ambient-veil" aria-hidden="true" /> : null}
    </>
  );
});

interface HaloLayer {
  halo: ThemeHalo;
  index: number;
  drift: number;
}

function groupHaloLayers(
  layers: HaloLayer[],
  orbits: boolean,
): { orbiting: boolean; layers: HaloLayer[] }[] {
  // Wrap only consecutive orbiting halos together so the wrappers and fixed
  // halos paint in the order declared by the theme.
  const groups: { orbiting: boolean; layers: HaloLayer[] }[] = [];
  for (const layer of layers) {
    const orbiting = orbits && layer.drift > 0;
    const previous = groups.at(-1);
    if (previous?.orbiting === orbiting) {
      previous.layers.push(layer);
    } else {
      groups.push({ orbiting, layers: [layer] });
    }
  }
  return groups;
}

function HaloField({ texture }: { texture: ThemeTexture }): React.JSX.Element {
  const { base, halos, motion, drift, intensity } = texture;
  const ambientRef = useRef<HTMLDivElement>(null);
  const layers = useMemo(
    () => halos.map((halo, index) => ({ halo, index, drift: drift ?? halo.drift ?? 0 })),
    [halos, drift],
  );
  // The slowest legacy halo sets the common pace. Each halo's own duration
  // still determines whether it participates when a shared duration is absent.
  const fieldDrift = layers.reduce((slowest, layer) => Math.max(slowest, layer.drift), 0);
  const orbits = motion === "circular" && fieldDrift > 0;
  // Remount every rotating wrapper on membership changes so their animations
  // start together, even when one group splits into several.
  const orbitKey = orbits
    ? layers.flatMap(({ index, drift }) => (drift > 0 ? [index] : [])).join(",")
    : "";
  // Only an explicit shared zero keeps a stopped simulation alive.
  const lavaSeconds = motion === "lava" && (fieldDrift > 0 || drift === 0) ? fieldDrift : null;
  useLavaMotion(ambientRef, layers, lavaSeconds);

  const renderHalo = ({ halo, index, drift }: HaloLayer): React.JSX.Element => (
    <Halo
      key={index}
      halo={halo}
      index={index}
      motion={motion}
      drift={drift}
      intensity={intensity}
    />
  );

  return (
    <div
      ref={ambientRef}
      className="ambient"
      aria-hidden="true"
      data-orbit={orbits ? "" : undefined}
      style={{ backgroundColor: base ?? undefined }}
    >
      {groupHaloLayers(layers, orbits).map(({ orbiting, layers: group }) => {
        const key = group[0].index;
        if (orbiting) {
          return (
            <div
              key={`${orbitKey}:${key}`}
              className="ambient-orbit"
              style={{ animationName: "cadencr-orbit", animationDuration: `${fieldDrift}s` }}
            >
              {group.map(renderHalo)}
            </div>
          );
        }
        return <Fragment key={key}>{group.map(renderHalo)}</Fragment>;
      })}
    </div>
  );
}

/**
 * A halo is positioned by its centre, so `size` (a diameter in `vw`) is pulled
 * back by half on each axis with margins rather than a transform — `transform`
 * belongs to the motion, and the two would fight.
 *
 * Under `lava` the halo gets no CSS animation at all: the simulation owns
 * `transform`, and a keyframe on the same property would win over the inline
 * value the loop writes.
 */
function Halo({
  halo,
  index,
  motion,
  drift,
  intensity,
}: {
  halo: ThemeHalo;
  index: number;
  motion: ThemeMotion;
  drift: number;
  intensity: number;
}): React.JSX.Element {
  const effectiveOpacity = Math.min(halo.opacity * intensity, 1.0);
  const animated = motion !== "still" && motion !== "lava" && drift > 0;

  const style = useMemo(() => {
    const base: React.CSSProperties = {
      width: `${halo.size}vw`,
      height: `${halo.size}vw`,
      left: `${halo.x}%`,
      top: `${halo.y}%`,
      marginLeft: `${-halo.size / 2}vw`,
      marginTop: `${-halo.size / 2}vw`,
      background: `radial-gradient(circle, ${halo.color}, transparent 70%)`,
      // No `filter` at all at zero, rather than `blur(0px)`: any filter value
      // gives the element its own rasterization pass, redone on every resize.
      filter: halo.blur > 0 ? `blur(${halo.blur}px)` : undefined,
      opacity: effectiveOpacity,
    };

    if (!animated) return base;

    if (motion === "glow") {
      return {
        ...base,
        // Glow animates opacity via keyframes; pass the base opacity as a CSS var.
        ["--halo-base-opacity" as string]: effectiveOpacity,
        animationName: "cadencr-glow",
        animationDuration: `${drift}s`,
      };
    }
    // circular (default): three drift paths on top of the shared orbit.
    return {
      ...base,
      animationName: `cadencr-drift-${(index % 3) + 1}`,
      animationDuration: `${drift}s`,
    };
  }, [halo, index, motion, drift, effectiveOpacity, animated]);

  return <div className="halo" style={style} />;
}

/**
 * The grain speckle, as an alpha mask rather than a colored image: the theme's
 * own `grain.color` fills the layer and this only decides where it shows. That
 * is what makes the color configurable at all — tinting the noise itself would
 * mean baking RGB into an feColorMatrix.
 *
 * `fractalNoise` at 0.7 with three octaves is the same speckle the Frost themes
 * have always used; the 0.7 alpha row keeps its density identical.
 */
const GRAIN_MASK =
  `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='180' height='180'>` +
  `<filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.7' numOctaves='3' stitchTiles='stitch'/>` +
  `<feColorMatrix values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 0.7 0'/></filter>` +
  `<rect width='100%25' height='100%25' filter='url(%23n)'/></svg>")`;
