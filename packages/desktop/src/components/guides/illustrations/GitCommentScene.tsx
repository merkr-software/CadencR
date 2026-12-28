import type { ReactElement } from "react";
import { AgentGlyph, Pointer } from "./agent-chat";
import {
  DIFF_HEADER,
  type DiffLine,
  DiffPanel,
  DiffRow,
  DiffTint,
  DiffTitle,
  DiffWords,
  LINE_HEIGHT,
} from "./diff-parts";
import { Bar, StatusMark, Step } from "./guide-parts";

const DIFF = { x: 14, y: 8, width: 268, height: 116 };
const BODY = { y: DIFF_HEADER + 4, height: 88 };
const REMOVED: DiffLine = { kind: "removed", indent: 8, words: [34, 64] };
/** The line the comment is about: as first written, then corrected. */
const TARGET_Y = LINE_HEIGHT;
const WRONG: DiffLine = { kind: "added", indent: 8, words: [34, 40] };
const RIGHT: DiffLine = { kind: "added", indent: 8, words: [34, 86, 28] };
const BOX = { x: 22, y: 28, width: 232, height: 33 };
/** What the comment pushes down; the last ones leave the panel. */
const BELOW: DiffLine[] = [
  { kind: "added", indent: 8, words: [58, 30] },
  { kind: "same", indent: 8, words: [26, 46] },
  { kind: "same", words: [40] },
  { kind: "same", words: [28, 72] },
  { kind: "same", indent: 8, words: [54] },
];

/** The comment, its send button, then the agent at work on it, then done. */
function Comment(): ReactElement {
  const middle = BOX.height / 2;
  return (
    <g transform={`translate(${BOX.x} ${BOX.y})`}>
      <g className="guide-anim guide-comment-open">
        <rect className="guide-comment-box" width={BOX.width} height={BOX.height} rx={6} />
        <Bar x={12} y={10} width={130} className="guide-bar-primary guide-grow guide-grow-at-6" />
        <Bar x={12} y={19} width={84} className="guide-bar-primary guide-grow guide-grow-at-7" />
        <g className="guide-anim guide-comment-send">
          <rect
            className="guide-bar-primary"
            x={206}
            y={middle - 8}
            width={16}
            height={16}
            rx={5}
          />
          <path className="guide-check" d={`M214 ${middle + 4}v-8m-3.5 3.5l3.5 -3.5l3.5 3.5`} />
        </g>
        <Step at={10} scale={0.6}>
          <AgentGlyph x={182} y={middle - 9} size={18} />
        </Step>
        <g className="guide-anim guide-comment-working">
          <StatusMark x={214} y={middle} state="working" r={5.5} />
        </g>
        <g className="guide-anim guide-comment-done">
          <circle className="guide-comment-done-disc" cx={214} cy={middle} r={8} />
          <path className="guide-comment-check" d={`M210.5 ${middle + 0.3}l2.5 2.5l4.5 -5`} />
        </g>
      </g>
    </g>
  );
}

/** A comment on a line goes to the agent, and the line comes back corrected. */
export function GitCommentScene(): ReactElement {
  return (
    <>
      <DiffPanel {...DIFF}>
        <DiffTitle width={DIFF.width} name={52} />
        {/* An inner drawing crops what leaves the panel. */}
        <svg y={BODY.y} width={DIFF.width} height={BODY.height}>
          <DiffRow y={0} width={DIFF.width} line={REMOVED} />
          <DiffTint y={TARGET_Y} width={DIFF.width} kind="added" />
          <g className="guide-story">
            <g className="guide-anim guide-comment-wrong">
              <DiffWords y={TARGET_Y} {...WRONG} />
              <path
                className="guide-comment-squiggle"
                d={`M70 ${TARGET_Y + 10}${"q2 -2.5 4 0t4 0".repeat(5)}`}
              />
            </g>
            <DiffWords y={TARGET_Y} {...RIGHT} className="guide-grow guide-grow-at-12" />
            <Comment />
          </g>
          <g className="guide-anim guide-comment-below">
            {BELOW.map((line, index) => (
              <DiffRow
                key={index}
                y={BOX.y + BOX.height + 4 + index * LINE_HEIGHT}
                width={DIFF.width}
                line={line}
              />
            ))}
          </g>
        </svg>
        <g className="guide-anim guide-comment-plus">
          <rect
            className="guide-bar-primary"
            x={5}
            y={BODY.y + TARGET_Y - 1}
            width={14}
            height={14}
            rx={4}
          />
          <path className="guide-check" d={`M12 ${BODY.y + TARGET_Y + 2.5}v7m-3.5 -3.5h7`} />
        </g>
      </DiffPanel>
      <Pointer className="guide-anim guide-comment-pointer" />
    </>
  );
}
