import type { CSSProperties, ReactElement, ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The states the drawings show, in the sidebar's colours and shapes. */
export type MarkState = "working" | "waiting";

/** A line of text, drawn as a bar: the guides are read in six languages. */
export function Bar({
  x,
  y,
  width,
  height = 4,
  className,
}: {
  x: number;
  y: number;
  width: number;
  height?: number;
  className?: string;
}): ReactElement {
  return (
    <rect
      className={cn("guide-bar", className)}
      x={x}
      y={y}
      width={width}
      height={height}
      rx={height / 2}
    />
  );
}

/** An agent's status: a turning arc while it works, a plain dot otherwise. */
export function StatusMark({
  x,
  y,
  state,
  r = 4.5,
}: {
  x: number;
  y: number;
  state: MarkState;
  r?: number;
}): ReactElement {
  return (
    <g transform={`translate(${x} ${y})`}>
      <g className="guide-mark">
        {state === "working" ? (
          <g className="guide-spin">
            <circle className="guide-spin-track" r={r} />
            <path className="guide-spin-arc" d={`M0 ${-r}A${r} ${r} 0 0 1 0 ${r}`} />
          </g>
        ) : (
          <circle className={`guide-dot-${state}`} r={r} />
        )}
      </g>
    </g>
  );
}

/**
 * Something that comes in at its turn of the loop. `at` picks the keyframes
 * (`guide-at-*`), `dx`/`dy` say where it comes from.
 */
export function Step({
  at,
  dx = 0,
  dy = 0,
  scale = 1,
  children,
}: {
  at: number;
  dx?: number;
  dy?: number;
  scale?: number;
  children: ReactNode;
}): ReactElement {
  const from = {
    "--guide-dx": `${dx}px`,
    "--guide-dy": `${dy}px`,
    "--guide-s": scale,
  } as CSSProperties;
  return (
    <g className={`guide-step guide-at-${at}`} style={from}>
      {children}
    </g>
  );
}
