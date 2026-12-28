import type { ReactElement } from "react";
import { AgentGlyph, AgentPane, Pointer } from "./agent-chat";
import { Bar, StatusMark, Step } from "./guide-parts";

/** Picked alone, then the two a followed project brings together. */
const PANES = [
  { x: 136, y: 8, width: 150, height: 55, at: 4 },
  { x: 136, y: 69, width: 72, height: 55, at: 8 },
  { x: 214, y: 69, width: 72, height: 55, at: 8 },
];

const CHECKBOX = { x: 17, width: 11, height: 11, rx: 3 };

function Checkbox({ y }: { y: number }): ReactElement {
  return <rect className="guide-checkbox" y={y} {...CHECKBOX} />;
}

function Checked({ y, at }: { y: number; at: number }): ReactElement {
  return (
    <Step at={at}>
      <rect className="guide-picked" x={13} y={y - 3} width={110} height={17} rx={5} />
      <rect className="guide-follow-on" y={y} {...CHECKBOX} />
      <path className="guide-check" d={`M${CHECKBOX.x + 2.8} ${y + 5.8}l2 2 3.6-4.2`} />
    </Step>
  );
}

function AgentRow({ y, x = 33, width }: { y: number; x?: number; width: number }): ReactElement {
  return (
    <>
      <AgentGlyph x={x} y={y - 2} />
      <Bar x={x + 20} y={y + 3.5} width={width} />
    </>
  );
}

/** A project of the list, its two agents, and the switch that follows it. */
function ProjectGroup(): ReactElement {
  return (
    <>
      <path className="guide-line guide-tree" d="M22 77V108M22 87H29M22 108H29" />
      <path
        className="guide-folder-glyph"
        d="M16 64.5a2 2 0 0 1 2-2h3l1.5 1.5h4a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-8.5a2 2 0 0 1-2-2z"
      />
      <Bar x={33} y={66} width={40} className="guide-bar-strong" />
      <rect className="guide-follow-off" x={96} y={62} width={22} height={12} rx={6} />
      <circle className="guide-follow-knob" cx={102} cy={68} r={4} />
      <Step at={7}>
        <rect className="guide-picked" x={30} y={79} width={93} height={17} rx={5} />
        <rect className="guide-picked" x={30} y={100} width={93} height={17} rx={5} />
        <rect className="guide-follow-on" x={96} y={62} width={22} height={12} rx={6} />
        <circle className="guide-follow-knob" cx={112} cy={68} r={4} />
      </Step>
      <AgentRow x={35} y={82} width={42} />
      <AgentRow x={35} y={103} width={34} />
    </>
  );
}

/** Ticking an agent brings it to the grid; following a project brings all of its own. */
export function AgentsComposeScene(): ReactElement {
  return (
    <>
      <rect className="guide-card" x={10} y={8} width={116} height={116} rx={6} />
      <Checkbox y={16} />
      <Checkbox y={37} />
      <g className="guide-story">
        <Checked y={16} at={3} />
      </g>
      <AgentRow y={16} width={52} />
      <AgentRow y={37} width={38} />
      {PANES.map(({ x, y, width, height }) => (
        <rect
          key={`${x}-${y}`}
          className="guide-slot"
          x={x + 0.5}
          y={y + 0.5}
          width={width - 1}
          height={height - 1}
          rx={6}
        />
      ))}
      <ProjectGroup />
      <g className="guide-story">
        {PANES.map(({ at, ...pane }) => (
          <Step key={`${pane.x}-${pane.y}`} at={at} dx={-44} scale={0.8}>
            <AgentPane {...pane}>
              <StatusMark x={pane.width - 11} y={11.5} state="working" r={4} />
              <Bar x={8} y={27} width={pane.width - 22} />
              <Bar x={8} y={36} width={pane.width * 0.6} />
            </AgentPane>
          </Step>
        ))}
        <Pointer className="guide-pointer-compose" />
      </g>
    </>
  );
}
