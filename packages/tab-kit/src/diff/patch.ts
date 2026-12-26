export type DiffSide = "old" | "new";

export interface DiffLine {
  kind: "context" | "add" | "del";
  /** Its number before and after; `null` on the side it is not in. */
  old: number | null;
  new: number | null;
  text: string;
}

export interface DiffHunk {
  oldStart: number;
  newStart: number;
  /** What it is inside of, as Git guesses it: often a function. */
  heading: string;
  lines: DiffLine[];
}

/** Lines of one side, from `from` to `to`. */
export interface DiffRange {
  side: DiffSide;
  from: number;
  to: number;
}

const HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/;

/** The hunks of one file's patch. What comes before the first one, such as `+++`, is left out. */
export function parsePatch(patch: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let old = 0;
  let next = 0;
  for (const raw of patch.split("\n")) {
    const header = HEADER.exec(raw);
    if (header) {
      old = Number(header[1]);
      next = Number(header[2]);
      hunks.push({ oldStart: old, newStart: next, heading: header[3]?.trim() ?? "", lines: [] });
      continue;
    }
    const lines = hunks.at(-1)?.lines;
    // "\ No newline at end of file" is about the line above, not a line.
    if (!lines || raw.startsWith("\\")) continue;
    const text = raw.slice(1).replace(/\r$/, "");
    if (raw.startsWith("+")) lines.push({ kind: "add", old: null, new: next++, text });
    else if (raw.startsWith("-")) lines.push({ kind: "del", old: old++, new: null, text });
    else if (raw.startsWith(" ")) lines.push({ kind: "context", old: old++, new: next++, text });
  }
  return hunks;
}

/** The side a line of the unified view stands for. */
export const sideOf = (line: DiffLine): DiffSide => (line.kind === "del" ? "old" : "new");

export const numberOn = (line: DiffLine, side: DiffSide): number | null =>
  side === "old" ? line.old : line.new;

/** The text of lines `from` to `to` of a side, `null` when the diff does not show them all. */
export function textAt(hunks: DiffHunk[], side: DiffSide, from: number, to: number): string | null {
  const wanted = hunks
    .flatMap((hunk) => hunk.lines)
    .filter((line) => {
      const number = numberOn(line, side);
      return number !== null && number >= from && number <= to;
    });
  return wanted.length === to - from + 1 ? wanted.map((line) => line.text).join("\n") : null;
}
