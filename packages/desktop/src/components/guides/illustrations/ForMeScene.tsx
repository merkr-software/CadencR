import type { ReactElement } from "react";
import { AgentPane } from "./agent-chat";
import { Bar, StatusMark, Step } from "./guide-parts";
import { ProjectHeader, ROW_PITCH, SidebarRow, type RowState } from "./sidebar-parts";

const ROW = { x: 19, width: 160 };
const FIRST_ROW_Y = 28;

/** In the order they come up: each goes to its place by urgency, not to the end. */
const COMING_UP: { state: RowState; slot: number; title: number; at: number }[] = [
  { state: "done", slot: 2, title: 84, at: 2 },
  { state: "waiting", slot: 0, title: 104, at: 6 },
  { state: "failed", slot: 1, title: 68, at: 10 },
];

/** The block's inbox, and a dot for "something waits". */
function ForMeHeader(): ReactElement {
  return (
    <>
      <path
        className="guide-forme-inbox"
        d="M24.5 18.5L27 13H34L36.5 18.5V22.5H24.5ZM24.5 18.5H28L29 20.5H32L33 18.5H36.5"
      />
      <Bar x={42} y={16} width={46} className="guide-bar-primary" />
    </>
  );
}

/** Agents at work; those that finish, ask or fail rise to the top, the most urgent first. */
export function ForMeScene(): ReactElement {
  return (
    <>
      <rect className="guide-card" x={14} y={7} width={170} height={118} rx={6} />
      <ForMeHeader />
      <g className="guide-forme-window">
        <AgentPane x={192} y={7} width={90} height={118}>
          <StatusMark x={79} y={11.5} state="working" r={4} />
          {[62, 74, 50, 68, 56].map((width, line) => (
            <Bar key={width} x={8} y={30 + line * 10} width={width} />
          ))}
        </AgentPane>
      </g>
      <g className="guide-story">
        <g className="guide-anim guide-forme-project">
          <ProjectHeader x={ROW.x} y={94} />
          <SidebarRow {...ROW} y={104} title={92} state="working" />
        </g>
        {COMING_UP.map(({ state, slot, title, at }) => {
          const row = { ...ROW, y: FIRST_ROW_Y + slot * ROW_PITCH, title };
          return (
            <g key={state} className={`guide-anim guide-forme-${state}`}>
              <SidebarRow {...row} state="working" />
              <Step at={at}>
                <SidebarRow {...row} state={state} tint={`guide-sidebar-row-tint-${state}`} />
              </Step>
            </g>
          );
        })}
      </g>
    </>
  );
}
