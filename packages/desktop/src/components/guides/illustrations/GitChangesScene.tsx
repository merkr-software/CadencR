import type { ReactElement } from "react";
import { AgentPane, Pointer } from "./agent-chat";
import {
  DIFF_HEADER,
  type DiffLine,
  DiffPanel,
  DiffRow,
  DiffSign,
  DiffTitle,
  LINE_HEIGHT,
} from "./diff-parts";
import { Bar, FileGlyph, StatusMark, Step } from "./guide-parts";

const LIST = { x: 14, y: 8, width: 98, height: 116 };
const DIFF = { x: 120, y: 8, width: 162, height: 116 };
const FILES = [
  { y: 29, name: 34, removed: true, at: 2 },
  { y: 54, name: 26, removed: false, at: 4 },
  { y: 79, name: 38, removed: true, at: 6 },
];
const FIRST_LINE_Y = DIFF_HEADER + 5;

/** What the agent writes in the first file, when each line lands. */
const FIRST: (DiffLine & { at: number })[] = [
  { kind: "same", words: [22, 48], at: 2 },
  { kind: "same", indent: 8, words: [38], at: 2 },
  { kind: "removed", indent: 8, words: [26, 42], at: 3 },
  { kind: "added", indent: 8, words: [26, 60], at: 4 },
  { kind: "added", indent: 8, words: [44], at: 5 },
  { kind: "same", indent: 8, words: [30, 22], at: 2 },
  { kind: "same", words: [14], at: 2 },
];
const NEW_FILE: DiffLine[] = [
  { kind: "added", words: [18, 54] },
  { kind: "added", words: [18, 36] },
  { kind: "added", words: [30, 24, 30] },
  { kind: "added", indent: 8, words: [52] },
  { kind: "added", indent: 8, words: [22, 58] },
  { kind: "added", words: [14] },
];
const LAST: DiffLine[] = [
  { kind: "same", words: [30, 40] },
  { kind: "removed", indent: 8, words: [48, 26] },
  { kind: "removed", indent: 8, words: [34] },
  { kind: "added", indent: 8, words: [48, 50] },
  { kind: "same", indent: 8, words: [24, 32] },
  { kind: "added", indent: 8, words: [32, 56] },
  { kind: "same", words: [14] },
];

function Lines({ lines }: { lines: DiffLine[] }): ReactElement {
  return (
    <>
      {lines.map((line, index) => (
        <DiffRow
          key={index}
          y={FIRST_LINE_Y + index * LINE_HEIGHT}
          width={DIFF.width}
          line={line}
        />
      ))}
    </>
  );
}

/** An agent's changed files come in; picking one shows its diff. */
export function GitChangesScene(): ReactElement {
  return (
    <>
      <AgentPane {...LIST}>
        <StatusMark x={LIST.width - 12} y={11.5} state="working" r={4} />
        <g className="guide-story">
          <Step at={2}>
            <rect
              className="guide-picked guide-anim guide-changes-picked"
              x={5}
              y={FILES[2]!.y}
              width={LIST.width - 10}
              height={20}
              rx={4}
            />
          </Step>
          {FILES.map((file) => (
            <Step key={file.y} at={file.at} dy={-5}>
              <FileGlyph x={11} y={file.y + 4.5} />
              <Bar x={26} y={file.y + 8} width={file.name} />
              <DiffSign x={file.removed ? 74 : 86} y={file.y + 10} kind="added" />
              {file.removed && <DiffSign x={86} y={file.y + 10} kind="removed" />}
            </Step>
          ))}
        </g>
      </AgentPane>
      <DiffPanel {...DIFF}>
        <g className="guide-story">
          <g className="guide-anim guide-changes-first">
            <Step at={2}>
              <DiffTitle width={DIFF.width} name={42} />
            </Step>
            {FIRST.map((line, index) => (
              <Step key={index} at={line.at}>
                <DiffRow y={FIRST_LINE_Y + index * LINE_HEIGHT} width={DIFF.width} line={line} />
              </Step>
            ))}
          </g>
          <g className="guide-anim guide-changes-new">
            <DiffTitle width={DIFF.width} name={32} removed={false} />
            <Lines lines={NEW_FILE} />
          </g>
          <g className="guide-anim guide-changes-last">
            <DiffTitle width={DIFF.width} name={48} />
            <Lines lines={LAST} />
          </g>
        </g>
      </DiffPanel>
      <g className="guide-story">
        <Pointer className="guide-anim guide-changes-pointer" />
      </g>
    </>
  );
}
