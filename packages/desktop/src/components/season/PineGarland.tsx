import { memo, type ReactElement } from "react";
import type { Ornament, Point } from "@/lib/season/garland-geometry";
import type { PineScene } from "@/lib/season/garland-scene";

/** Bauble colours; the scene refers to them by index (see BAUBLE_COLOR_COUNT). */
const BAUBLE_COLORS = ["#d92b3f", "#e8b449", "#3f82da", "#d9e0ea"] as const;

/** A ribbon bow around the origin: two tails, two loops and the knot. */
const BOW_TAILS = "M-1 1L-6.5 11.5L-3.4 10L-1.3 13.4ZM1 1L6.5 11.5L3.4 10L1.3 13.4Z";
const BOW_LOOPS =
  "M0 0C-3-7.5-12.5-8.5-12.5-2.2-12.5 4.2-4 4 0 0ZM0 0C3-7.5 12.5-8.5 12.5-2.2 12.5 4.2 4 4 0 0Z";
const BOW_SCALE = 0.82;

function Berries({ x, y }: { x: number; y: number }): ReactElement {
  return (
    <g className="season-berries">
      <circle cx={x - 1.7} cy={y + 0.9} r={1.5} />
      <circle cx={x + 1.6} cy={y + 0.6} r={1.5} />
      <circle cx={x - 0.1} cy={y - 1.3} r={1.5} />
    </g>
  );
}

function Bauble({ x, y, r, colorIndex }: Omit<Ornament, "kind">): ReactElement {
  return (
    <g>
      <circle
        className="season-bauble"
        cx={x}
        cy={y}
        r={r}
        fill={BAUBLE_COLORS[colorIndex % BAUBLE_COLORS.length]}
      />
      <circle cx={x - r * 0.32} cy={y - r * 0.36} r={r * 0.28} fill="#fff" opacity={0.6} />
    </g>
  );
}

function Bow({ x, y }: Point): ReactElement {
  return (
    <g transform={`translate(${x} ${y}) scale(${BOW_SCALE})`}>
      <path className="season-bow-tail" d={BOW_TAILS} />
      <path className="season-bow-loop" d={BOW_LOOPS} />
      <circle className="season-bow-knot" r={2.3} />
    </g>
  );
}

/**
 * The classic (unlit) garland: a bushy pine rope with berries, baubles and a
 * red ribbon bow at each hook. Colours are fixed palette values, so it reads on
 * every theme.
 */
export const PineGarland = memo(function PineGarland({
  scene,
}: {
  scene: PineScene;
}): ReactElement {
  return (
    <g className="season-pine">
      <path className="season-pine-rope-shadow" d={scene.rope} />
      <path className="season-pine-rope" d={scene.rope} />
      <path className="season-needles season-needles-dark" d={scene.needles.dark} />
      <path className="season-needles season-needles-mid" d={scene.needles.mid} />
      <path className="season-needles season-needles-light" d={scene.needles.light} />
      {scene.ornaments.map((ornament, i) =>
        ornament.kind === "berries" ? (
          <Berries key={i} x={ornament.x} y={ornament.y} />
        ) : (
          <Bauble key={i} {...ornament} />
        ),
      )}
      {scene.bows.map((bow) => (
        <Bow key={bow.x} x={bow.x} y={bow.y} />
      ))}
    </g>
  );
});
