import type { ReactElement } from "react";
import { Bar, Step } from "./guide-parts";

const MAIN_Y = 92;
const BRANCH_Y = 42;
/** Where the branch's own commits sit, and when each one lands. */
const COMMITS = [
  { x: 126, at: 6 },
  { x: 154, at: 7 },
  { x: 182, at: 8 },
];

/** A branch leaves the main line, gains commits, then joins it back. */
export function WorktreeBranchScene(): ReactElement {
  return (
    <>
      <path className="guide-line guide-line-main" d={`M16 ${MAIN_Y}H280`} />
      <Bar x={22} y={110} width={38} height={6} />
      <g className="guide-story">
        <path
          className="guide-line guide-line-branch guide-draw-out"
          pathLength={1}
          d={`M72 ${MAIN_Y}C100 ${MAIN_Y} 94 ${BRANCH_Y} 122 ${BRANCH_Y}H188`}
        />
        <path
          className="guide-line guide-line-branch guide-draw-back"
          pathLength={1}
          d={`M188 ${BRANCH_Y}C216 ${BRANCH_Y} 210 ${MAIN_Y} 238 ${MAIN_Y}`}
        />
        <Step at={4} dy={4}>
          <rect className="guide-chip" x={124} y={14} width={60} height={14} rx={7} />
          <Bar x={134} y={18.5} width={40} height={5} className="guide-bar-primary" />
        </Step>
        {COMMITS.map((commit) => (
          <Step key={commit.x} at={commit.at} scale={0.4}>
            <circle className="guide-commit-branch" cx={commit.x} cy={BRANCH_Y} r={8} />
          </Step>
        ))}
      </g>
      <circle className="guide-commit" cx={34} cy={MAIN_Y} r={7} />
      <circle className="guide-commit" cx={72} cy={MAIN_Y} r={7} />
      <g className="guide-story">
        <Step at={12} scale={0.4}>
          <circle className="guide-commit-merge" cx={238} cy={MAIN_Y} r={8} />
        </Step>
      </g>
    </>
  );
}
