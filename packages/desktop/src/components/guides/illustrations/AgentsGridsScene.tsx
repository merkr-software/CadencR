import type { ReactElement } from "react";
import { AgentPane, Composer, Pointer, UserBubble } from "./agent-chat";
import { Bar, StatusMark, Step } from "./guide-parts";

const PANE = { y: 8, width: 86, height: 116 };
const COLUMNS = [14, 105, 196] as const;
const LINE_WIDTHS = [70, 58, 66];
/** The two answers the third agent offers; the first one gets picked. */
const ANSWERS_Y = [58, 74] as const;

/** Lines the agent writes, each when its turn of the loop comes. */
function Reply({ y, at }: { y: number; at: (number | null)[] }): ReactElement {
  return (
    <>
      {at.map((turn, index) => (
        <Bar
          key={index}
          x={8}
          y={y + index * 9}
          width={LINE_WIDTHS[index % LINE_WIDTHS.length] ?? 60}
          className={turn === null ? undefined : `guide-grow guide-grow-at-${turn}`}
        />
      ))}
    </>
  );
}

function Working(): ReactElement {
  return <StatusMark x={PANE.width - 11} y={11.5} state="working" r={4} />;
}

/** An agent asks; the user answers there, and it goes back to work. */
function AskingPane(): ReactElement {
  return (
    <AgentPane x={COLUMNS[2]} {...PANE}>
      <Working />
      <Reply y={32} at={[null, null]} />
      {ANSWERS_Y.map((y) => (
        <g key={y}>
          <rect className="guide-answer" x={7} y={y} width={72} height={12} rx={4} />
          <Bar x={14} y={y + 4} width={38} />
        </g>
      ))}
      <Step at={10}>
        <rect
          className="guide-answer-picked"
          x={7}
          y={ANSWERS_Y[0]}
          width={72}
          height={12}
          rx={4}
        />
        <Bar x={14} y={ANSWERS_Y[0] + 4} width={38} className="guide-bar-on-primary" />
      </Step>
      <g transform="translate(0 92)">
        <Reply y={0} at={[11, 12]} />
      </g>
      <g className="guide-asking">
        <rect className="guide-asking-ring" width={PANE.width} height={PANE.height} rx={6} />
        <circle className="guide-asking-back" cx={PANE.width - 11} cy={11.5} r={6} />
        <StatusMark x={PANE.width - 11} y={11.5} state="waiting" r={4.5} />
      </g>
    </AgentPane>
  );
}

/** One conversation makes room for two more; the last one is answered in place. */
export function AgentsGridsScene(): ReactElement {
  return (
    <>
      <g className="guide-make-room">
        <AgentPane x={COLUMNS[0]} {...PANE}>
          <Working />
          <UserBubble right={78} y={26} width={50} />
          <Reply y={49} at={[null, 6, 8, 12]} />
          <Composer y={95} width={74} />
        </AgentPane>
      </g>
      <g className="guide-story">
        <Step at={3} dx={36}>
          <AgentPane x={COLUMNS[1]} {...PANE}>
            <Working />
            <UserBubble right={78} y={26} width={36} />
            <Reply y={49} at={[null, null, 7, 11]} />
            <Composer y={95} width={74} />
          </AgentPane>
        </Step>
        <Step at={5} dx={36}>
          <AskingPane />
        </Step>
        <Pointer className="guide-pointer-answer" />
      </g>
    </>
  );
}
