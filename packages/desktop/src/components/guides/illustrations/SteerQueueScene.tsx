import type { ReactElement, ReactNode } from "react";
import { AgentPane, Pointer } from "./agent-chat";
import { Bar, StatusMark, Step } from "./guide-parts";
import { RowMark } from "./sidebar-parts";

const PANE = { x: 14, y: 6, width: 268, height: 120 };
const RIGHT = 260;

/** The message box and its two ways to send: into the work now, or for after it. */
function RunningComposer(): ReactElement {
  return (
    <>
      <rect className="guide-composer" x={8} y={97} width={252} height={17} rx={6} />
      <rect className="guide-bar-primary" x={212} y={99.5} width={22} height={12} rx={3.5} />
      <Turn x={223} y={105.5} className="guide-check" />
      <rect className="guide-chip" x={236} y={99.5} width={22} height={12} rx={3.5} />
      <Clock x={247} y={105.5} />
      <Bar
        x={16}
        y={103.5}
        width={74}
        className="guide-anim guide-steer-typed guide-steer-typed-now"
      />
      <Bar
        x={16}
        y={103.5}
        width={58}
        className="guide-anim guide-steer-typed guide-steer-typed-later"
      />
    </>
  );
}

/** "Now": the way the button and its message bend the work. */
function Turn({ x, y, className }: { x: number; y: number; className: string }): ReactElement {
  return (
    <path
      className={className}
      transform={`translate(${x} ${y})`}
      d="M-4-3V0.5H4M1.5-2L4 0.5L1.5 3"
    />
  );
}

/** A sent message, with the mark of the button that sent it. */
function Sent({
  y,
  width,
  children,
}: {
  y: number;
  width: number;
  children: ReactNode;
}): ReactElement {
  return (
    <g transform={`translate(${RIGHT - width} ${y})`}>
      <rect className="guide-bubble" width={width} height={15} rx={6} />
      {children}
      <Bar x={22} y={5.5} width={width - 31} className="guide-bar-primary" />
    </g>
  );
}

/** "Later": the mark of the button, then of the message that waits. */
function Clock({ x, y }: { x: number; y: number }): ReactElement {
  return (
    <path
      className="guide-steer-clock"
      transform={`translate(${x} ${y})`}
      d="M-4 0a4 4 0 1 0 8 0a4 4 0 1 0-8 0M0-2.2V0L1.7 1"
    />
  );
}

/** One message turns the agent's work at once; the other waits above the box until it is done. */
export function SteerQueueScene(): ReactElement {
  return (
    <AgentPane {...PANE}>
      <g className="guide-anim guide-steer-busy">
        <StatusMark x={PANE.width - 13} y={11.5} state="working" />
      </g>
      <Bar x={8} y={26} width={124} />
      <RunningComposer />
      <g className="guide-story">
        <Step at={2} dy={64}>
          <Sent y={31} width={104}>
            <Turn x={12} y={7.5} className="guide-steer-turn" />
          </Sent>
        </Step>
        <Bar
          x={8}
          y={52}
          width={112}
          className="guide-bar-primary guide-anim guide-grow guide-steer-turned"
        />
        <Bar
          x={8}
          y={62}
          width={132}
          className="guide-bar-primary guide-anim guide-grow guide-steer-turned-on"
        />
        <g className="guide-anim guide-steer-queued">
          <rect
            className="guide-steer-queue-row"
            x={14.5}
            y={77.5}
            width={239}
            height={15}
            rx={5}
          />
          <Clock x={25} y={85} />
          <Bar x={35} y={83} width={57} className="guide-bar-primary" />
        </g>
        <Step at={10} scale={0.5}>
          <RowMark x={152} y={64} state="done" />
        </Step>
        <Step at={12} dy={8}>
          <Sent y={69} width={88}>
            <Clock x={12} y={7.5} />
          </Sent>
        </Step>
        <Bar x={8} y={87} width={140} className="guide-anim guide-grow guide-steer-next" />
        <Pointer className="guide-anim guide-pointer-steer" />
      </g>
    </AgentPane>
  );
}
