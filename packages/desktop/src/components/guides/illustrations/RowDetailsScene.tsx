import type { ReactElement } from "react";
import { AgentGlyph, Pointer } from "./agent-chat";
import { DiffSign } from "./diff-parts";
import { Bar, StatusMark, Step } from "./guide-parts";
import { ProjectHeader, ROW_PITCH, RowMark, SidebarRow } from "./sidebar-parts";

const ROW = { x: 19, width: 88 };
const ROWS = [44, 52, 36, 48];
const HOVERED = 1;
const rowY = (index: number): number => 29 + index * ROW_PITCH;

/** The conversation's tasks: three get ticked, the last is under way. */
const TASKS = [
  { width: 56, at: 5 },
  { width: 64, at: 6 },
  { width: 48, at: 7 },
  { width: 58, at: null },
];

/** How far its tasks are: a segment each, then the list. */
function Tasks(): ReactElement {
  return (
    <>
      {TASKS.map(({ width, at }, index) => {
        const y = 48 + index * 17;
        const segment = { x: 9 + index * 21.5, y: 29, width: 19.5, height: 5, rx: 2 };
        return (
          <g key={width}>
            <rect className="guide-bar" {...segment} />
            <circle className="guide-checkbox" cx={14} cy={y} r={4.5} />
            <Bar x={26} y={y - 2} width={width} />
            {at === null ? (
              <>
                <rect className="guide-dot-waiting" {...segment} />
                <circle className="guide-dot-waiting" cx={14} cy={y} r={2.25} />
              </>
            ) : (
              <Step at={at}>
                <rect className="guide-added" {...segment} />
                <RowMark x={14} y={y} state="done" />
              </Step>
            )}
          </g>
        );
      })}
    </>
  );
}

/** A dial that fills up to `share`, with what it measures in its middle. */
function Dial({
  x,
  share,
  tone,
  glyph,
}: {
  x: number;
  share: number;
  tone: string;
  glyph: string;
}): ReactElement {
  return (
    <g transform={`translate(${x} 91)`}>
      <circle className="guide-details-gauge-track" r={10} />
      <path
        className={`guide-details-gauge guide-anim guide-details-dial ${tone}`}
        pathLength={1}
        d={arc(share)}
      />
      <path className="guide-details-gauge-glyph" d={glyph} />
    </g>
  );
}

function arc(share: number): string {
  const angle = share * 2 * Math.PI;
  const end = `${(10 * Math.sin(angle)).toFixed(2)} ${(-10 * Math.cos(angle)).toFixed(2)}`;
  return `M0-10A10 10 0 ${share > 0.5 ? 1 : 0} 1 ${end}`;
}

const PROCESSOR =
  "M-3-3H3V3H-3ZM-1.5-3V-5M1.5-3V-5M-1.5 3V5M1.5 3V5M-3-1.5H-5M-3 1.5H-5M3-1.5H5M3 1.5H5";
const MEMORY = "M-5-2.5H5V2H-5ZM-3.5 2V4M0 2V4M3.5 2V4M-2-0.8V0.5M2-0.8V0.5";

/** What it changed, and the processor and memory it uses. */
function Rail(): ReactElement {
  return (
    <>
      <DiffSign x={110} y={34} kind="added" />
      <rect
        className="guide-added guide-grow guide-grow-at-8"
        x={118}
        y={32}
        width={36}
        height={4}
        rx={2}
      />
      <DiffSign x={110} y={49} kind="removed" />
      <rect
        className="guide-details-removed guide-grow guide-grow-at-8"
        x={118}
        y={47}
        width={18}
        height={4}
        rx={2}
      />
      <Dial x={115} share={0.64} tone="guide-details-gauge-processor" glyph={PROCESSOR} />
      <Dial x={145} share={0.38} tone="guide-details-gauge-memory" glyph={MEMORY} />
    </>
  );
}

/** The pointer rests on a conversation; a card opens beside it and tells how it goes. */
export function RowDetailsScene(): ReactElement {
  return (
    <>
      <rect className="guide-card" x={14} y={7} width={98} height={118} rx={6} />
      <ProjectHeader x={ROW.x} y={19} />
      {ROWS.map((title, index) => (
        <SidebarRow
          key={title}
          {...ROW}
          y={rowY(index)}
          title={title}
          state={index === 3 ? "working" : "idle"}
        />
      ))}
      <g className="guide-story">
        <Step at={2}>
          <SidebarRow
            {...ROW}
            y={rowY(HOVERED)}
            title={ROWS[HOVERED]!}
            state="working"
            tint="guide-picked"
          />
        </Step>
        <Step at={3} dx={-14} scale={0.94}>
          <g transform="translate(120 7)">
            <rect className="guide-card guide-details-card" width={162} height={118} rx={6} />
            <path className="guide-sidebar-rule" d="M0 21.5H162M99.5 21.5V118M99.5 63.5H162" />
            <AgentGlyph x={7} y={3.5} />
            <Bar x={27} y={9} width={58} className="guide-bar-strong" />
            <StatusMark x={150} y={11} state="working" r={4} />
            <Tasks />
            <Rail />
          </g>
        </Step>
        <Pointer className="guide-anim guide-pointer-details" />
      </g>
    </>
  );
}
