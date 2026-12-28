import type { ReactElement } from "react";
import { AgentGlyph } from "./agent-chat";
import { Laptop, Phone, PHONE } from "./device-parts";
import { Bar, StatusMark, Step } from "./guide-parts";

const SCREEN = { x: 28, y: 15, width: 152, height: 94 };
const HAND = { x: 208, y: 8 };

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The two answers on offer; the first one gets picked, on both screens at once. */
function Answers({ boxes }: { boxes: [Box, Box] }): ReactElement {
  return (
    <>
      {boxes.map((box) => (
        <g key={`${box.x}-${box.y}`}>
          <rect className="guide-answer" {...box} rx={4} />
          <Bar x={box.x + 7} y={box.y + box.height / 2 - 2} width={box.width * 0.55} />
        </g>
      ))}
      <Step at={10}>
        <rect className="guide-answer-picked" {...boxes[0]} rx={4} />
        <Bar
          x={boxes[0].x + 7}
          y={boxes[0].y + boxes[0].height / 2 - 2}
          width={boxes[0].width * 0.55}
          className="guide-bar-on-primary"
        />
      </Step>
    </>
  );
}

/** The agent's mark: at work, and yellow over it while it waits for an answer. */
function Status({ x, y, r }: { x: number; y: number; r: number }): ReactElement {
  return (
    <>
      <StatusMark x={x} y={y} state="working" r={r} />
      <g className="guide-anim guide-phone-asks">
        <circle className="guide-asking-back" cx={x} cy={y} r={r + 1.8} />
        <StatusMark x={x} y={y} state="waiting" r={r + 0.5} />
      </g>
    </>
  );
}

/** The agent stays on the computer; its question is answered from the phone. */
export function PhoneFollowScene(): ReactElement {
  return (
    <>
      <Laptop {...SCREEN}>
        <AgentGlyph x={9} y={7} size={18} />
        <Bar x={33} y={14} width={42} className="guide-bar-strong" />
        <Bar x={11} y={33} width={118} />
        <Bar x={11} y={42} width={92} />
      </Laptop>
      <Phone {...HAND}>
        <AgentGlyph x={7} y={16} size={14} />
        <Bar x={25} y={21} width={18} className="guide-bar-strong" />
      </Phone>
      <g className="guide-story">
        <g transform={`translate(${SCREEN.x} ${SCREEN.y})`}>
          <Step at={3}>
            <Answers
              boxes={[
                { x: 10, y: 52, width: 63, height: 14 },
                { x: 79, y: 52, width: 63, height: 14 },
              ]}
            />
          </Step>
          <Bar x={11} y={74} width={126} className="guide-grow guide-grow-at-12" />
          <Bar x={11} y={82} width={80} className="guide-grow guide-grow-at-12" />
          <rect
            className="guide-asking-ring guide-anim guide-phone-asks"
            width={SCREEN.width}
            height={SCREEN.height}
            rx={7}
          />
          <Status x={138} y={16} r={5.5} />
        </g>
        <g transform={`translate(${HAND.x} ${HAND.y})`}>
          <Bar x={8} y={102} width={42} className="guide-grow guide-grow-at-12" />
          <rect className="guide-asking-ring guide-anim guide-phone-asks" {...PHONE} rx={12} />
          <Status x={55} y={23} r={4} />
          <Step at={5} dx={-70} scale={0.8}>
            <Bar x={8} y={39} width={50} />
            <Bar x={8} y={48} width={36} />
            <Answers
              boxes={[
                { x: 7, y: 59, width: 52, height: 16 },
                { x: 7, y: 80, width: 52, height: 16 },
              ]}
            />
          </Step>
          <g transform="translate(46 68)">
            <circle className="guide-anim guide-phone-tap" r={8} />
          </g>
        </g>
      </g>
    </>
  );
}
