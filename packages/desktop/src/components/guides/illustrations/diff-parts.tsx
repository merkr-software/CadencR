import type { ReactElement, ReactNode } from "react";
import { Bar, FileGlyph } from "./guide-parts";

export type DiffKind = "same" | "added" | "removed";

/** The words of a line of code: how far in it starts, then each one's width. */
export interface DiffLine {
  kind: DiffKind;
  indent?: number;
  words: number[];
}

export const LINE_HEIGHT = 12;
export const DIFF_HEADER = 23;
const CODE_X = 24;
const WORD_GAP = 4;

/** A green plus or a red minus, centred on its point. */
export function DiffSign({
  x,
  y,
  kind,
}: {
  x: number;
  y: number;
  kind: Exclude<DiffKind, "same">;
}): ReactElement {
  return (
    <path
      className={`guide-diff-sign guide-diff-sign-${kind}`}
      d={`M${x - 3} ${y}h6${kind === "added" ? `M${x} ${y - 3}v6` : ""}`}
    />
  );
}

/** The words of a line, without its colour. */
export function DiffWords({
  y,
  kind,
  indent = 0,
  words,
  className = "",
}: DiffLine & { y: number; className?: string }): ReactElement {
  let x = CODE_X + indent;
  return (
    <g className={className}>
      {words.map((width, index) => {
        const start = x;
        x += width + WORD_GAP;
        return (
          <Bar
            key={index}
            x={start}
            y={y + 4}
            width={width}
            className={`guide-diff-text-${kind}`}
          />
        );
      })}
    </g>
  );
}

/** The colour of a changed line, from edge to edge, with its sign. */
export function DiffTint({
  y,
  width,
  kind,
}: {
  y: number;
  width: number;
  kind: DiffKind;
}): ReactElement | null {
  if (kind === "same") return null;
  return (
    <>
      <rect
        className={`guide-diff-tint-${kind}`}
        x={0.5}
        y={y}
        width={width - 1}
        height={LINE_HEIGHT}
      />
      <DiffSign x={12} y={y + LINE_HEIGHT / 2} kind={kind} />
    </>
  );
}

export function DiffRow({
  y,
  width,
  line,
}: {
  y: number;
  width: number;
  line: DiffLine;
}): ReactElement {
  return (
    <>
      <DiffTint y={y} width={width} kind={line.kind} />
      <DiffWords y={y} {...line} />
    </>
  );
}

/** What a diff's header says: its file, and that lines came and went. */
export function DiffTitle({
  width,
  name,
  removed = true,
}: {
  width: number;
  name: number;
  removed?: boolean;
}): ReactElement {
  return (
    <>
      <FileGlyph x={8} y={6} />
      <Bar x={CODE_X} y={9.5} width={name} className="guide-bar-strong" />
      <DiffSign x={width - (removed ? 25 : 12)} y={11.5} kind="added" />
      {removed && <DiffSign x={width - 12} y={11.5} kind="removed" />}
    </>
  );
}

/** The box of one file's diff, its header ruled off. */
export function DiffPanel({
  x,
  y,
  width,
  height,
  children,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  children: ReactNode;
}): ReactElement {
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect className="guide-card" width={width} height={height} rx={6} />
      <path className="guide-diff-rule" d={`M0 ${DIFF_HEADER}H${width}`} />
      {children}
    </g>
  );
}
