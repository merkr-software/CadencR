import type { ReactElement } from "react";
import { Pointer } from "./agent-chat";
import { Bar, Step } from "./guide-parts";

const MAIN_Y = 110;
const BRANCH_Y = 68;
/** The three things the button does, in the order it offers them. */
const COMMIT_X = 92;
const PUSH_X = 148;
const PULL_X = 204;
const BUTTON = { x: 96, y: 10, width: 104, height: 28 };

function CommitGlyph(): ReactElement {
  return <path d="M-7 0h3.5M3.5 0h3.5M3.5 0a3.5 3.5 0 1 1 -7 0a3.5 3.5 0 1 1 7 0" />;
}

function PushGlyph(): ReactElement {
  return <path d="M0 5.5V-5.5M-4.5 -1L0 -5.5L4.5 -1" />;
}

/** Two branches' dots, the second one's line on its way to the first. */
function PullRequestGlyph(): ReactElement {
  return (
    <path d="M-2.3 -4.5a2 2 0 1 1 -4 0a2 2 0 1 1 4 0M-4.3 -2.5V6.5M6.3 4.5a2 2 0 1 1 -4 0a2 2 0 1 1 4 0M4.3 2.5V-2.5a2 2 0 0 0 -2 -2H0" />
  );
}

/** One button for the next step: its icon changes once the last one is done. */
function ActionButton(): ReactElement {
  const middle = BUTTON.y + BUTTON.height / 2;
  return (
    <g className="guide-anim guide-ship-button">
      <rect className="guide-card guide-ship-frame" {...BUTTON} rx={7} />
      <path className="guide-ship-divider" d={`M176 ${BUTTON.y}v${BUTTON.height}`} />
      <path className="guide-ship-chevron" d={`M184.5 ${middle - 1.8}l3.5 3.5l3.5 -3.5`} />
      <g className="guide-ship-glyph" transform={`translate(114 ${middle})`}>
        <g className="guide-anim guide-ship-commit">
          <CommitGlyph />
        </g>
        <g className="guide-anim guide-ship-push">
          <PushGlyph />
        </g>
        <g className="guide-anim guide-ship-pull">
          <PullRequestGlyph />
        </g>
      </g>
      <Bar x={129} y={middle - 2.5} width={36} height={5} className="guide-bar-strong" />
    </g>
  );
}

/** The same button commits, pushes, then opens the pull request. */
export function GitShipScene(): ReactElement {
  return (
    <>
      <path className="guide-line guide-line-main" d={`M16 ${MAIN_Y}H280`} />
      <path
        className="guide-line guide-line-branch"
        d={`M36 ${MAIN_Y}C64 ${MAIN_Y} 56 ${BRANCH_Y} 84 ${BRANCH_Y}H${COMMIT_X}`}
      />
      <circle className="guide-commit" cx={36} cy={MAIN_Y} r={7} />
      <g className="guide-story">
        <path
          className="guide-line guide-line-branch guide-anim guide-ship-to-push"
          pathLength={1}
          d={`M${COMMIT_X} ${BRANCH_Y}H${PUSH_X}`}
        />
        <path
          className="guide-line guide-line-branch guide-anim guide-ship-to-pull"
          pathLength={1}
          d={`M${PUSH_X} ${BRANCH_Y}H${PULL_X}`}
        />
        <path
          className="guide-line guide-line-branch guide-anim guide-ship-to-main"
          pathLength={1}
          d={`M${PULL_X} ${BRANCH_Y}H212C240 ${BRANCH_Y} 232 ${MAIN_Y} 260 ${MAIN_Y}`}
        />
        <Step at={3} scale={0.4}>
          <circle className="guide-commit-branch" cx={COMMIT_X} cy={BRANCH_Y} r={8} />
        </Step>
        <Step at={7} scale={0.4}>
          <circle className="guide-commit-branch" cx={PUSH_X} cy={BRANCH_Y} r={12} />
          <g className="guide-ship-node" transform={`translate(${PUSH_X} ${BRANCH_Y})`}>
            <PushGlyph />
          </g>
        </Step>
        <Step at={10} scale={0.4}>
          <circle className="guide-commit-merge" cx={PULL_X} cy={BRANCH_Y} r={12} />
          <g
            className="guide-ship-node guide-ship-node-on"
            transform={`translate(${PULL_X} ${BRANCH_Y})`}
          >
            <PullRequestGlyph />
          </g>
        </Step>
        <Step at={12} scale={0.4}>
          <circle className="guide-commit-branch" cx={260} cy={MAIN_Y} r={7} />
        </Step>
      </g>
      <ActionButton />
      <Pointer className="guide-anim guide-ship-pointer" />
    </>
  );
}
