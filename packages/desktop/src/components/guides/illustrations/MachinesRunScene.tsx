import { MonitorIcon } from "lucide-react";
import type { ReactElement } from "react";
import { AgentGlyph, Pointer, UserBubble } from "./agent-chat";
import { Laptop } from "./device-parts";
import { Bar, StatusMark, Step } from "./guide-parts";
import { Glyph } from "./window-parts";

const HERE = { x: 18, y: 12, width: 156, height: 100 };
const THERE = { x: 204, y: 52, width: 74, height: 60 };
/** The reply: written over there, shown here as it comes. */
const REPLY = [
  { here: 124, there: 56, at: 8 },
  { here: 96, there: 42, at: 10 },
  { here: 110, there: 50, at: 12 },
];

/** A machine's name, as the composer's token and its menu show it. */
function Machine({ x, y, width }: { x: number; y: number; width: number }): ReactElement {
  return (
    <>
      <Glyph icon={MonitorIcon} x={x} y={y} size={10} />
      <Bar x={x + 14} y={y + 3} width={width} />
    </>
  );
}

/** The composer: which machine runs the agent, then send. */
function LaunchComposer(): ReactElement {
  return (
    <>
      <rect className="guide-composer" x={8} y={70} width={140} height={22} rx={6} />
      <rect className="guide-bar-primary" x={131} y={75} width={12} height={12} rx={4} />
      <rect className="guide-machines-token" x={13} y={74} width={54} height={14} rx={4} />
      <g className="guide-anim guide-machines-before">
        <Machine x={17} y={76} width={26} />
      </g>
      <Step at={5}>
        <g className="guide-machines-picked">
          <rect className="guide-machines-token-on" x={13} y={74} width={54} height={14} rx={4} />
          <Machine x={17} y={76} width={18} />
        </g>
      </Step>
      <path className="guide-machines-chevron" d="M59.5 80l2.2 2.2 2.2-2.2" />
    </>
  );
}

function MachineMenu(): ReactElement {
  return (
    <g className="guide-anim guide-machines-menu">
      <rect
        className="guide-card guide-machines-popover"
        x={13}
        y={30}
        width={76}
        height={38}
        rx={6}
      />
      <rect
        className="guide-picked guide-anim guide-machines-hover"
        x={17}
        y={50}
        width={68}
        height={15}
        rx={4}
      />
      <Machine x={21} y={35} width={40} />
      <Machine x={21} y={52.5} width={28} />
    </g>
  );
}

/** The other machine is picked: the agent works there, its reply shows here too. */
export function MachinesRunScene(): ReactElement {
  return (
    <>
      <path className="guide-line guide-line-main" d="M175 82H203" />
      <Laptop {...THERE} />
      <Laptop {...HERE}>
        <LaunchComposer />
      </Laptop>
      <g className="guide-story">
        <g transform={`translate(${HERE.x} ${HERE.y})`}>
          <Step at={6} dy={20}>
            <UserBubble right={148} y={9} width={78} />
          </Step>
          {REPLY.map(({ here, at }, line) => (
            <Bar
              key={at}
              x={10}
              y={33 + line * 10}
              width={here}
              className={`guide-grow guide-grow-at-${at}`}
            />
          ))}
          <MachineMenu />
        </g>
        <Step at={6}>
          <path className="guide-line guide-line-branch" d="M175 82H203" />
        </Step>
        <g transform={`translate(${THERE.x} ${THERE.y})`}>
          <rect
            className="guide-machines-target guide-anim guide-machines-hover"
            width={THERE.width}
            height={THERE.height}
            rx={7}
          />
          <Step at={7} scale={0.6}>
            <AgentGlyph x={8} y={6} size={18} />
            <StatusMark x={60} y={15} state="working" r={5.5} />
          </Step>
          {REPLY.map(({ there, at }, line) => (
            <Bar
              key={at}
              x={9}
              y={31 + line * 8}
              width={there}
              className={`guide-grow guide-grow-at-${at}`}
            />
          ))}
        </g>
        <Pointer className="guide-anim guide-machines-pointer" />
      </g>
    </>
  );
}
