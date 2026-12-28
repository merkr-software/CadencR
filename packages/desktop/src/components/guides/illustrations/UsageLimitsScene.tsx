import type { ReactElement } from "react";
import { AgentGlyph, AgentPane, UserBubble } from "./agent-chat";
import { Bar, StatusMark, Step } from "./guide-parts";
import { ProjectHeader, SidebarRow } from "./sidebar-parts";

const GAUGE = { x: 23, y: 103, width: 80, height: 13, rx: 3.5 };

/** The foot of the sidebar: what is left of the plan. It drains, runs out, then fills again. */
function Gauge(): ReactElement {
  return (
    <>
      <path className="guide-sidebar-rule" d="M14 76.5H112" />
      <AgentGlyph x={22} y={82} />
      <Bar x={42} y={87.5} width={32} className="guide-bar-strong" />
      <rect className="guide-limits-track" {...GAUGE} />
      <g className="guide-anim guide-limits-level">
        <rect className="guide-bar-primary" {...GAUGE} />
        <rect className="guide-dot-waiting guide-anim guide-limits-low" {...GAUGE} />
      </g>
      <g className="guide-anim guide-limits-out">
        <rect className="guide-sidebar-row-failed" {...GAUGE} width={7} />
        <rect className="guide-limits-empty" {...GAUGE} />
      </g>
    </>
  );
}

/** Stopped by the limit: a clock runs until the reset. */
function Pause(): ReactElement {
  return (
    <g transform="translate(8 67)">
      <rect className="guide-limits-pause" width={146} height={20} rx={5} />
      <circle className="guide-limits-clock" cx={14} cy={10} r={6} />
      <path className="guide-limits-clock" d="M14 10H16.5" />
      <g transform="translate(14 10)">
        <path className="guide-limits-clock guide-anim guide-limits-hand" d="M0 0V-4" />
      </g>
      <Bar x={28} y={8} width={64} className="guide-dot-waiting" />
    </g>
  );
}

/** An agent works while its plan's gauge drains; out of it, it pauses until the reset, then resumes. */
export function UsageLimitsScene(): ReactElement {
  return (
    <>
      <rect className="guide-card" x={14} y={8} width={98} height={116} rx={6} />
      <ProjectHeader x={19} y={20} />
      <SidebarRow x={19} y={30} width={88} title={48} state="idle" tint="guide-picked" />
      <SidebarRow x={19} y={49} width={88} title={36} state="idle" />
      <Gauge />
      <AgentPane x={120} y={8} width={162} height={116}>
        <g className="guide-anim guide-limits-busy">
          <StatusMark x={150} y={11.5} state="working" />
        </g>
        <path className="guide-limits-stopped guide-anim guide-limits-out" d="M148 8V15M152 8V15" />
        <UserBubble right={154} y={25} width={66} />
        <g className="guide-story">
          <Bar x={8} y={46} width={138} className="guide-anim guide-grow guide-limits-line-1" />
          <Bar x={8} y={55} width={112} className="guide-anim guide-grow guide-limits-line-2" />
          <Step at={7}>
            <Pause />
          </Step>
          <Bar x={8} y={95} width={130} className="guide-grow guide-grow-at-11" />
          <Bar x={8} y={104} width={96} className="guide-grow guide-grow-at-12" />
        </g>
      </AgentPane>
    </>
  );
}
