import { memo, useId, type ReactElement } from "react";
import type { Bulb } from "@/lib/season/garland-geometry";
import type { LightScene } from "@/lib/season/garland-scene";

interface BulbColor {
  base: string;
  light: string;
  dark: string;
}

/** Bulb colours; the scene refers to them by index (see BULB_COLOR_COUNT). */
const BULB_COLORS: readonly BulbColor[] = [
  { base: "#ff4d57", light: "#ffd3d6", dark: "#b3202c" },
  { base: "#ffa62b", light: "#ffe5b8", dark: "#bf6f00" },
  { base: "#fff0b8", light: "#ffffff", dark: "#d9bf6a" },
  { base: "#3fdc85", light: "#cbf8de", dark: "#1b9a55" },
  { base: "#4aa8ff", light: "#d0e9ff", dark: "#1d70c4" },
  { base: "#c77dff", light: "#efd8ff", dark: "#8741c2" },
];

/** Bulbs are drawn a little under full size so they clear the header text. */
const BULB_SCALE = 0.9;

/** A teardrop bulb hanging from its socket, which sits on the wire at the origin. */
const BULB_SHAPE = "M-1.6 3.2C-3.8 6.3-3.4 10.4 0 11.8 3.4 10.4 3.8 6.3 1.6 3.2Z";

function BulbGradients({ uid }: { uid: string }): ReactElement {
  return (
    <defs>
      {BULB_COLORS.map((color, i) => (
        <g key={color.base}>
          <radialGradient id={`${uid}-glass-${i}`} cx="40%" cy="30%" r="75%">
            <stop offset="0%" stopColor={color.light} />
            <stop offset="45%" stopColor={color.base} />
            <stop offset="100%" stopColor={color.dark} />
          </radialGradient>
          <radialGradient id={`${uid}-halo-${i}`}>
            <stop offset="0%" stopColor={color.base} stopOpacity={0.55} />
            <stop offset="100%" stopColor={color.base} stopOpacity={0} />
          </radialGradient>
        </g>
      ))}
    </defs>
  );
}

function BulbView({ bulb, uid }: { bulb: Bulb; uid: string }): ReactElement {
  return (
    <g transform={`translate(${bulb.x} ${bulb.y}) rotate(${bulb.tilt}) scale(${BULB_SCALE})`}>
      <g
        className="season-bulb-lit"
        data-pattern={bulb.pattern}
        style={{ animationDelay: `-${bulb.delay}s` }}
      >
        <circle cy={7.6} r={9} fill={`url(#${uid}-halo-${bulb.colorIndex})`} />
        <path d={BULB_SHAPE} fill={`url(#${uid}-glass-${bulb.colorIndex})`} />
        <ellipse cx={-1.1} cy={6.1} rx={0.8} ry={1.6} fill="#fff" opacity={0.6} />
      </g>
      <rect className="season-socket" x={-1.7} y={-0.2} width={3.4} height={3.6} rx={0.7} />
    </g>
  );
}

/**
 * A string of lights: a green cable draped over the pine garland with a bulb
 * hanging from a socket every few px. Each bulb twinkles on its own pattern and
 * phase through CSS, so the global animations kill-switch can freeze them.
 */
export const LightStrand = memo(function LightStrand({
  scene,
}: {
  scene: LightScene;
}): ReactElement {
  const uid = useId().replace(/:/g, "");
  return (
    <g className="season-lights">
      <BulbGradients uid={uid} />
      <path className="season-wire" d={scene.wire} />
      {scene.bulbs.map((bulb, i) => (
        <BulbView key={i} bulb={bulb} uid={uid} />
      ))}
    </g>
  );
});
