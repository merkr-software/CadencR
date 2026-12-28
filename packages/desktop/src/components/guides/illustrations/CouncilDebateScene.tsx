import type { CSSProperties, ReactElement } from "react";
import { UserBubble } from "./agent-chat";
import { AgentDisc, type Voice } from "./council-parts";
import { Bar, CheckDisc, Step } from "./guide-parts";

interface Member {
  voice: Voice;
  x: number;
  at: number;
  /** Its answer: its own lines, then what it takes from the others. */
  lines: number[];
  heard: { voice: Voice; width: number; at: number }[];
}

const MEMBERS: Member[] = [
  { voice: "a", x: 54, at: 2, lines: [58, 42], heard: [{ voice: "b", width: 50, at: 10 }] },
  {
    voice: "b",
    x: 148,
    at: 3,
    lines: [46, 60],
    heard: [
      { voice: "a", width: 52, at: 7 },
      { voice: "c", width: 36, at: 7 },
    ],
  },
  { voice: "c", x: 242, at: 4, lines: [60, 50], heard: [{ voice: "b", width: 38, at: 10 }] },
];
const TOP = 35;
const BOTTOM = 82;
const SEATS_Y = 107;

/** Remarks from one member to its neighbour: two to the middle, then its reply to both. */
const REMARKS: { voice: Voice; from: number; to: number; wave: 1 | 2 }[] = [
  { voice: "a", from: 82, to: 120, wave: 1 },
  { voice: "c", from: 214, to: 176, wave: 1 },
  { voice: "b", from: 120, to: 82, wave: 2 },
  { voice: "b", from: 176, to: 214, wave: 2 },
];

const shift = (x: number): CSSProperties => ({ "--guide-dx": `${x}px` }) as CSSProperties;

/** A speech bubble with a tail above each speaker. */
function speech(left: number, right: number, speakers: number[]): string {
  const tails = speakers.toReversed().map((x) => `H${x + 6}L${x} ${BOTTOM + 7}L${x - 6} ${BOTTOM}`);
  return `M${left + 7} ${TOP}H${right - 7}q7 0 7 7V${BOTTOM - 7}q0 7-7 7${tails.join("")}H${left + 7}q-7 0-7-7V${TOP + 7}q0-7 7-7Z`;
}

function Answer({ x, at, lines, heard }: Member): ReactElement {
  return (
    <g className="guide-anim guide-council-apart" style={shift((148 - x) * 0.15)}>
      <Step at={at} dy={14} scale={0.7}>
        <path className="guide-card" d={speech(x - 40, x + 40, [x])} />
        {lines.map((width, index) => (
          <Bar key={index} x={x - 31} y={TOP + 8 + index * 9} width={width} />
        ))}
        {heard.map((line, index) => (
          <g key={line.voice} className={`guide-voice-${line.voice}`}>
            <Bar
              x={x - 31}
              y={TOP + 26 + index * 9}
              width={line.width}
              className={`guide-council-said guide-grow guide-grow-at-${line.at}`}
            />
          </g>
        ))}
      </Step>
    </g>
  );
}

/** One question, three answers, remarks between them, then one answer from all three. */
export function CouncilDebateScene(): ReactElement {
  return (
    <>
      <UserBubble right={208} y={11} width={120} />
      <g className="guide-story">
        {MEMBERS.map((member) => (
          <Answer key={member.voice} {...member} />
        ))}
        {REMARKS.map(({ voice, from, to, wave }) => (
          <g key={`${voice}-${from}`} transform={`translate(${from} ${SEATS_Y})`}>
            <g
              className={`guide-anim guide-council-remark guide-council-remark-${wave} guide-voice-${voice}`}
              style={shift(to - from)}
            >
              <rect className="guide-council-disc" x={-11} y={-7} width={22} height={14} rx={5} />
              <Bar x={-6} y={-2} width={12} className="guide-council-said" />
            </g>
          </g>
        ))}
        <g className="guide-anim guide-council-together">
          <path
            className="guide-card guide-council-conclusion"
            d={speech(
              14,
              282,
              MEMBERS.map(({ x }) => x),
            )}
          />
          <Step at={12} scale={0.4}>
            <CheckDisc x={36} y={58.5} />
          </Step>
          <Bar x={56} y={45} width={92} className="guide-bar-strong guide-grow guide-grow-at-12" />
          <Bar x={56} y={56.5} width={204} className="guide-grow guide-grow-at-12" />
          <Bar x={56} y={68} width={160} className="guide-grow guide-grow-at-12" />
        </g>
      </g>
      {MEMBERS.map(({ voice, x }) => (
        <g key={voice} transform={`translate(${x} ${SEATS_Y})`}>
          <AgentDisc voice={voice} r={13} />
        </g>
      ))}
    </>
  );
}
