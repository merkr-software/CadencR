import type { CSSProperties, ReactElement } from "react";
import { Pointer, UserBubble } from "./agent-chat";
import { AgentDisc, type Voice } from "./council-parts";
import { Bar, CheckDisc, Step } from "./guide-parts";

/** The lanes, each with when its result comes in; the middle one is kept. */
const LANES: { voice: Voice; y: number; at: number; kept?: boolean }[] = [
  { voice: "a", y: 24, at: 6 },
  { voice: "b", y: 66, at: 8, kept: true },
  { voice: "c", y: 108, at: 5 },
];
const START = 98;
const FINISH = 188;
const CARD = { x: 208, width: 74, height: 32 };

/** The same page made three times, each its own way. */
function Page({ voice }: { voice: Voice }): ReactElement {
  if (voice === "a") {
    return (
      <>
        <Bar x={8} y={7} width={26} className="guide-bar-strong" />
        <Bar x={8} y={15} width={32} />
        <Bar x={8} y={22} width={22} />
        <rect className="guide-council-picture" x={48} y={7} width={18} height={18} rx={3} />
      </>
    );
  }
  if (voice === "b") {
    return (
      <>
        <rect className="guide-council-picture" x={8} y={7} width={18} height={18} rx={3} />
        <Bar x={32} y={7} width={24} className="guide-bar-strong" />
        <Bar x={32} y={15} width={34} />
        <Bar x={32} y={22} width={28} />
      </>
    );
  }
  return (
    <>
      <rect className="guide-council-picture" x={8} y={7} width={58} height={8} rx={3} />
      <Bar x={8} y={20} width={24} className="guide-bar-strong" />
      <Bar x={36} y={20} width={30} />
    </>
  );
}

const runner = (dx: number, scale: number): CSSProperties =>
  ({ "--guide-dx": `${dx}px`, "--guide-sx": scale }) as CSSProperties;

function Lane({ voice, y, at, kept }: (typeof LANES)[number]): ReactElement {
  const run = `guide-anim guide-council-run guide-council-run-${voice}`;
  return (
    <>
      {/* Hides the track under a dimmed disc. */}
      <g transform={`translate(${FINISH} ${y})`}>
        <circle className={`guide-council-back ${run}`} style={runner(START - FINISH, 1)} r={11} />
      </g>
      <g className={kept ? undefined : "guide-anim guide-council-lost"}>
        <g className={`guide-voice-${voice}`}>
          <rect
            className={`guide-council-said ${run}`}
            style={runner(0, 0)}
            x={START}
            y={y - 1.5}
            width={FINISH - START}
            height={3}
          />
          <g transform={`translate(${FINISH} ${y})`}>
            <g className={run} style={runner(START - FINISH, 1)}>
              <AgentDisc voice={voice} r={11} />
            </g>
          </g>
        </g>
        <Step at={at} dx={-14} scale={0.7}>
          <g transform={`translate(${CARD.x} ${y - 16})`}>
            <rect className="guide-card" width={CARD.width} height={CARD.height} rx={5} />
            <Page voice={voice} />
          </g>
        </Step>
      </g>
    </>
  );
}

/** One task, three agents each on its own branch; the results compared, one kept. */
export function CouncilRaceScene(): ReactElement {
  return (
    <>
      {LANES.map(({ voice, y }) => (
        <g key={voice}>
          <path
            className="guide-line guide-line-main guide-council-track"
            d={`M62 66C82 66 76 ${y} ${START} ${y}H${CARD.x}`}
          />
          <rect
            className="guide-slot guide-anim guide-council-slot"
            x={CARD.x + 0.5}
            y={y - 15.5}
            width={CARD.width - 1}
            height={CARD.height - 1}
            rx={5}
          />
        </g>
      ))}
      <rect className="guide-council-back" x={14} y={59} width={48} height={14} rx={6} />
      <UserBubble right={62} y={59} width={48} />
      <g className="guide-story">
        {LANES.map((lane) => (
          <Lane key={lane.voice} {...lane} />
        ))}
        <Step at={12}>
          <rect
            className="guide-council-kept"
            x={CARD.x}
            y={50}
            width={CARD.width}
            height={CARD.height}
            rx={5}
          />
        </Step>
        <Step at={12} scale={0.4}>
          <CheckDisc x={280} y={51} />
        </Step>
        <Pointer className="guide-anim guide-council-pointer" />
      </g>
    </>
  );
}
