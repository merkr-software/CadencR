import { useMemo, useState, type PointerEvent, type ReactElement } from "react";
import { PACE_MS } from "@/hooks/useFeatureResources";
import { formatElapsed } from "@/lib/format-elapsed";
import { useUiTranslation } from "@/lib/i18n/ui";
import { HISTORY_MS, type ResourceSample } from "./useResourceHistory";

/** Two samples further apart than this were not measured in between: a dotted line joins them. */
const GAP_MS = PACE_MS.resting * 1.5;
const HEIGHT = 32;

interface Point {
  /** From the left edge, as a share of the width. */
  x: number;
  y: number;
  sample: ResourceSample;
}

/**
 * One figure: its name, its value, and its curve over the last minutes. Under the pointer, the value goes back to that moment, and the name
 * says how long ago it was.
 */
export function ResourceCurve({
  name,
  color,
  samples,
  floor,
  read,
  format,
}: {
  name: string;
  color: string;
  samples: readonly ResourceSample[];
  /** The least the scale goes up to: a resting process keeps a flat line. */
  floor: number;
  read: (sample: ResourceSample) => number;
  format: (value: number) => string;
}): ReactElement {
  const { t } = useUiTranslation();
  const [pointed, setPointed] = useState<number | null>(null);
  const latest = samples.at(-1);
  const top = Math.max(floor, ...samples.map(read)) * 1.1;
  const points = useMemo<Point[]>(() => {
    const end = samples.at(-1)?.at ?? 0;
    return samples.map((sample) => ({
      sample,
      x: 1 - (end - sample.at) / HISTORY_MS,
      y: HEIGHT - (read(sample) / top) * (HEIGHT - 2) - 1,
    }));
  }, [read, samples, top]);
  const shown = pointed === null ? undefined : nearest(points, pointed);
  const sample = shown?.sample ?? latest;
  const past = shown && latest && shown.sample !== latest ? latest.at - shown.sample.at : null;
  const point = (event: PointerEvent<HTMLDivElement>): void => {
    const box = event.currentTarget.getBoundingClientRect();
    setPointed((event.clientX - box.left) / box.width);
  };
  return (
    <figure data-resource-curve={name} className="min-w-0">
      <figcaption className="flex items-baseline gap-2 pb-1">
        <span className="min-w-0 truncate text-xs text-muted-foreground tabular-nums">
          {past === null
            ? name
            : t("workspace.home.resources.ago", "{{time}} ago", { time: formatElapsed(past) })}
        </span>
        <span className="ml-auto shrink-0 text-[15px] leading-5 font-semibold tabular-nums">
          {sample ? format(read(sample)) : "—"}
        </span>
      </figcaption>
      <div
        aria-hidden
        className="relative"
        style={{ height: HEIGHT }}
        onPointerMove={point}
        onPointerLeave={() => setPointed(null)}
      >
        <CurveLines points={points} color={color} />
        {shown && (
          <span
            className="absolute size-2 -translate-1/2 rounded-full"
            style={{ left: `${shown.x * 100}%`, top: shown.y, backgroundColor: color }}
          />
        )}
      </div>
    </figure>
  );
}

/** The line over a wash of its color, dotted where nothing was measured. */
function CurveLines({ points, color }: { points: readonly Point[]; color: string }): ReactElement {
  const runs = useMemo(() => measuredRuns(points), [points]);
  return (
    <svg
      viewBox={`0 0 1 ${HEIGHT}`}
      preserveAspectRatio="none"
      className="absolute inset-0 size-full overflow-visible"
    >
      {runs.map((run, index) => {
        const before = runs[index - 1]?.at(-1);
        return (
          <g key={run[0].sample.at}>
            {before && (
              <path
                d={line([before, run[0]])}
                className="stroke-muted-foreground/50"
                strokeWidth={1}
                strokeDasharray="1 3"
                vectorEffect="non-scaling-stroke"
              />
            )}
            <path d={area(run)} fill={color} fillOpacity={0.16} />
            <path
              d={line(run)}
              fill="none"
              stroke={color}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          </g>
        );
      })}
    </svg>
  );
}

function nearest(points: readonly Point[], x: number): Point | undefined {
  return points.reduce<Point | undefined>(
    (best, point) =>
      best === undefined || Math.abs(point.x - x) < Math.abs(best.x - x) ? point : best,
    undefined,
  );
}

/** The runs of samples measured one after the other. */
function measuredRuns(points: readonly Point[]): Point[][] {
  const runs: Point[][] = [];
  for (const point of points) {
    const run = runs.at(-1);
    const before = run?.at(-1);
    if (run && before && point.sample.at - before.sample.at <= GAP_MS) run.push(point);
    else runs.push([point]);
  }
  return runs;
}

function line(points: readonly Point[]): string {
  const path = points.map(({ x, y }, index) => `${index === 0 ? "M" : "L"}${x} ${y}`).join(" ");
  // A lone sample still draws its round cap: a dot.
  return points.length === 1 ? `${path} h0` : path;
}

function area(points: readonly Point[]): string {
  const [first] = points;
  const last = points[points.length - 1];
  return `${line(points)} L${last.x} ${HEIGHT} L${first.x} ${HEIGHT} Z`;
}
