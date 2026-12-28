import type { CSSProperties, ReactElement } from "react";
import { AgentGlyph, Composer, Pointer, UserBubble } from "./agent-chat";
import { Bar } from "./guide-parts";

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const TOP = 34;
const HEIGHT = 90;

const grid = (column: number, row: number): Box => ({
  x: 14 + column * 137,
  y: TOP + row * 48,
  width: 131,
  height: 42,
});
const column = (index: number): Box => ({
  x: 14 + index * 68.5,
  y: TOP,
  width: 62.5,
  height: HEIGHT,
});
const beside = (index: number): Box => ({ x: 196, y: TOP + index * 32, width: 86, height: 26 });
const LARGE: Box = { x: 14, y: TOP, width: 176, height: HEIGHT };

/** Each pane in the three layouts; it is drawn in the last one. */
const PANES: { grid: Box; columns: Box; large: Box }[] = [
  { grid: grid(0, 0), columns: column(0), large: LARGE },
  { grid: grid(1, 0), columns: column(1), large: beside(0) },
  { grid: grid(0, 1), columns: column(2), large: beside(1) },
  { grid: grid(1, 1), columns: column(3), large: beside(2) },
];

/** The boxes of a pane in turn, and how far each is from the last one. */
function places(pane: (typeof PANES)[number]): CSSProperties {
  const { large } = pane;
  const vars: Record<string, string> = {};
  for (const [key, box] of [
    ["g", pane.grid],
    ["c", pane.columns],
    ["l", large],
  ] as const) {
    vars[`--guide-${key}x`] = `${box.x}px`;
    vars[`--guide-${key}y`] = `${box.y}px`;
    vars[`--guide-${key}w`] = `${box.width}px`;
    vars[`--guide-${key}h`] = `${box.height}px`;
    vars[`--guide-${key}dx`] = `${box.x - large.x}px`;
    vars[`--guide-${key}dy`] = `${box.y - large.y}px`;
  }
  return vars as CSSProperties;
}

/** The header's three layout buttons: grid, columns, one large. */
function LayoutButtons(): ReactElement {
  return (
    <>
      <rect className="guide-card" x={98} y={5} width={100} height={23} rx={6} />
      <rect className="guide-layout-pill" x={101} y={8} width={30} height={17} rx={4} />
      <path
        className="guide-glyph"
        d="M110 11h5v5h-5zM117 11h5v5h-5zM110 18h5v5h-5zM117 18h5v5h-5z"
      />
      <path className="guide-glyph" d="M141.5 11h3v12h-3zM146.5 11h3v12h-3zM151.5 11h3v12h-3z" />
      <path className="guide-glyph" d="M174 11h7v12h-7zM183 11h4v5h-4zM183 18h4v5h-4z" />
    </>
  );
}

/** A pointer presses each layout; the same agents rearrange themselves. */
export function AgentsLayoutScene(): ReactElement {
  return (
    <>
      <LayoutButtons />
      <g className="guide-story">
        {PANES.map((pane, index) => (
          <g key={index} style={places(pane)}>
            <rect className="guide-card guide-morph" {...pane.large} rx={5} />
            <g transform={`translate(${pane.large.x} ${pane.large.y})`}>
              <g className="guide-follow">
                <AgentGlyph x={5} y={3} />
                <Bar x={24} y={8.5} width={28} className="guide-bar-strong" />
                <g className="guide-in-grid">
                  <Bar x={8} y={23} width={104} />
                  <Bar x={8} y={31} width={76} />
                </g>
                <g className="guide-in-columns">
                  {[26, 35, 44, 53, 62, 71].map((y, line) => (
                    <Bar key={y} x={8} y={y} width={[46, 38, 44, 30, 46, 34][line] ?? 40} />
                  ))}
                </g>
              </g>
            </g>
          </g>
        ))}
        <g className="guide-more" transform={`translate(${LARGE.x} ${LARGE.y})`}>
          <UserBubble right={168} y={16} width={74} />
          <Bar x={8} y={37} width={150} />
          <Bar x={8} y={46} width={118} />
          <Bar x={8} y={55} width={136} />
          <Composer y={69} width={164} />
        </g>
      </g>
      <Pointer className="guide-pointer-layout" />
    </>
  );
}
