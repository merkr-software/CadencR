import type { ReactElement } from "react";
import { cn } from "@/lib/utils";
import { Bar, StatusMark } from "./guide-parts";

export type RowState = "working" | "waiting" | "failed" | "done" | "idle";

const ROW_HEIGHT = 17;
/** From one row to the next. */
export const ROW_PITCH = 19;

/** A check or a cross, centred on 0,0. */
const MARK_GLYPHS: Partial<Record<RowState, string>> = {
  done: "M-2.4 0.2L-0.7 1.9L2.4-1.7",
  failed: "M-1.8-1.8L1.8 1.8M1.8-1.8L-1.8 1.8",
};

/** What a conversation is at, in the sidebar's colours. */
export function RowMark({ x, y, state }: { x: number; y: number; state: RowState }): ReactElement {
  if (state === "working" || state === "waiting") {
    return <StatusMark x={x} y={y} state={state} />;
  }
  const glyph = MARK_GLYPHS[state];
  return (
    <g transform={`translate(${x} ${y})`}>
      <g className="guide-mark">
        <circle className={`guide-sidebar-row-${state}`} r={glyph ? 5 : 2.5} />
        {glyph && <path className="guide-check" d={glyph} />}
      </g>
    </g>
  );
}

/** A conversation's row. With a `tint` it is opaque: it can cover or pass over others. */
export function SidebarRow({
  x,
  y,
  width,
  title,
  state,
  tint,
}: {
  x: number;
  y: number;
  width: number;
  /** Width of its title. */
  title: number;
  state: RowState;
  /** Class that paints the row's background. */
  tint?: string;
}): ReactElement {
  const box = { x, y, width, height: ROW_HEIGHT, rx: 5 };
  return (
    <>
      {tint && <rect className="guide-sidebar-row-back" {...box} />}
      {tint && <rect className={tint} {...box} />}
      <RowMark x={x + 11} y={y + ROW_HEIGHT / 2} state={state} />
      <Bar
        x={x + 23}
        y={y + ROW_HEIGHT / 2 - 2}
        width={title}
        className={cn(tint && "guide-bar-strong")}
      />
    </>
  );
}

/** A project's name over its conversations; `y` is the middle of the line. */
export function ProjectHeader({
  x,
  y,
  title = 38,
}: {
  x: number;
  y: number;
  title?: number;
}): ReactElement {
  return (
    <>
      <path
        className="guide-folder-glyph"
        transform={`translate(${x + 5} ${y - 5.5})`}
        d="M0 2a2 2 0 0 1 2-2h3l1.5 1.5h4a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H2a2 2 0 0 1-2-2z"
      />
      <Bar x={x + 23} y={y - 2} width={title} className="guide-bar-strong" />
    </>
  );
}
