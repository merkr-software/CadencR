import type { PromptRange } from "./types";

/** An open fenced block: what a line must hold to close it. */
export interface PromptFence {
  marker: "`" | "~";
  length: number;
}

export type FenceLine =
  | { kind: "open"; language: string; markEnd: number; next: PromptFence }
  | { kind: "inside"; next: PromptFence }
  | { kind: "close"; next: null }
  | { kind: "outside"; next: null };

const FENCE_OPEN = /^\s*(`{3,}|~{3,})(.*)$/s;
const FENCE_CLOSE = /^\s*(`{3,}|~{3,})\s*$/;

/** What `line` is to fenced code, given the block open before it. */
export function readFenceLine(line: string, fence: PromptFence | null): FenceLine {
  if (fence) {
    const run = FENCE_CLOSE.exec(line)?.[1];
    const closes = run !== undefined && run[0] === fence.marker && run.length >= fence.length;
    return closes ? { kind: "close", next: null } : { kind: "inside", next: fence };
  }
  const open = FENCE_OPEN.exec(line);
  if (!open) return { kind: "outside", next: null };
  const [, run, info] = open;
  const marker = run[0] === "~" ? "~" : "`";
  // "```ts```" is inline code, not a block that swallows the rest of the prompt.
  if (marker === "`" && info.includes("`")) return { kind: "outside", next: null };
  return {
    kind: "open",
    language: info.trim().split(/\s/, 1)[0],
    markEnd: line.length - info.length,
    next: { marker, length: run.length },
  };
}

export interface InlineCodeSpan extends PromptRange {
  /** Length of the backtick run on each side. */
  ticks: number;
}

interface TickRun {
  start: number;
  /** Where an opening run starts: past a first backtick escaped with `\`. */
  openStart: number;
  end: number;
}

function tickRuns(line: string): TickRun[] {
  return Array.from(line.matchAll(/`+/g), (match) => {
    const start = match.index;
    return {
      start,
      openStart: start + (isEscaped(line, start) ? 1 : 0),
      end: start + match[0].length,
    };
  });
}

/** Whether an odd number of backslashes precedes `index`. */
function isEscaped(text: string, index: number): boolean {
  let start = index;
  while (text[start - 1] === "\\") start--;
  return (index - start) % 2 === 1;
}

/**
 * Splits a line between inline code and `candidates` (ordered, no overlap),
 * whichever starts first winning: a reference inside code is code, and a
 * backtick inside a conversation title opens nothing.
 */
export function splitInlineCode<T extends PromptRange>(
  line: string,
  candidates: readonly T[],
): { code: InlineCodeSpan[]; kept: T[] } {
  if (!line.includes("`")) return { code: [], kept: [...candidates] };
  const runs = tickRuns(line);
  const closers = new Map<number, TickRun[]>();
  for (const run of runs.toReversed()) {
    const length = run.end - run.start;
    const sameLength = closers.get(length);
    if (sameLength) sameLength.push(run);
    else closers.set(length, [run]);
  }
  const code: InlineCodeSpan[] = [];
  const kept: T[] = [];
  let cursor = 0;
  let next = 0;
  const keepUntil = (limit: number): void => {
    for (; next < candidates.length && candidates[next].start < limit; next++) {
      if (candidates[next].start < cursor) continue;
      kept.push(candidates[next]);
      cursor = candidates[next].end;
    }
  };
  for (const run of runs) {
    keepUntil(run.start);
    if (run.start < cursor || run.openStart === run.end) continue;
    const ticks = run.end - run.openStart;
    const sameLength = closers.get(ticks);
    while (sameLength?.length && sameLength[sameLength.length - 1].start <= run.start) {
      sameLength.pop();
    }
    const closer = sameLength?.[sameLength.length - 1];
    if (!closer) continue;
    code.push({ start: run.openStart, end: closer.end, ticks });
    cursor = closer.end;
  }
  keepUntil(line.length + 1);
  return { code, kept };
}
