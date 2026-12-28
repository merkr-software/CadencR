import type { ReactElement } from "react";
import { Bar, StatusMark, Step } from "./guide-parts";

const FOLDER = "M0 7Q0 0 7 0H28L36 9H73Q80 9 80 16V61Q80 68 73 68H7Q0 68 0 61V7Z";
const LINES = [
  { y: 23, width: 40 },
  { y: 37, width: 56 },
  { y: 51, width: 32 },
];
const ORIGINAL_X = 12;

/** The lines each copy rewrites on its own, and when. */
const COPIES = [
  {
    x: 108,
    at: 2,
    edits: [
      { line: 1, width: 58, at: 6 },
      { line: 2, width: 46, at: 10 },
    ],
  },
  {
    x: 204,
    at: 4,
    edits: [
      { line: 0, width: 46, at: 8 },
      { line: 1, width: 58, at: 11 },
    ],
  },
];

function Folder(): ReactElement {
  return (
    <>
      <path className="guide-card guide-folder" d={FOLDER} />
      {LINES.map((line) => (
        <Bar key={line.y} x={11} y={line.y} width={line.width} height={5} />
      ))}
    </>
  );
}

/** A project folder gives two copies; agents change them, not the original. */
export function WorktreeIsolationScene(): ReactElement {
  return (
    <>
      <g className="guide-story">
        {COPIES.map((copy) => (
          <Step key={copy.x} at={copy.at} dx={ORIGINAL_X - copy.x}>
            <g transform={`translate(${copy.x} 32)`}>
              <Folder />
              {copy.edits.map((edit) => (
                <rect
                  key={edit.line}
                  className={`guide-added guide-grow guide-grow-at-${edit.at}`}
                  x={11}
                  y={LINES[edit.line]!.y}
                  width={edit.width}
                  height={5}
                  rx={2.5}
                />
              ))}
              <StatusMark x={66} y={24} state="working" r={5} />
            </g>
          </Step>
        ))}
      </g>
      {/* Drawn last: the copies slide out from behind it. */}
      <g transform={`translate(${ORIGINAL_X} 32)`}>
        <Folder />
      </g>
    </>
  );
}
