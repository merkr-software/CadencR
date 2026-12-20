import type { PromptRange } from "./types";

export interface EmphasisPair {
  style: "strong" | "em" | "strike";
  /** The marks themselves. */
  open: PromptRange;
  close: PromptRange;
}

interface Run extends PromptRange {
  char: string;
}

const WORD = /[\p{L}\p{N}_]/u;
// Written without spaces between words: `これは**重要**です` is emphasis.
const UNSPACED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
const DUNDER_NAME = /^[a-z\d]+(?:_[a-z\d]+)*$/;

function isWord(char: string | undefined): boolean {
  return char !== undefined && WORD.test(char) && !UNSPACED_SCRIPT.test(char);
}

function isBlank(char: string | undefined): boolean {
  return char === undefined || /\s/.test(char);
}

/**
 * Stricter than CommonMark so that code pasted as prose stays plain: marks
 * inside a word or a path (`2*3*4`, `src/*\/a_*.ts`) neither open nor close.
 */
function canOpen(text: string, { start, end }: PromptRange): boolean {
  const after = text[end];
  return (
    !isBlank(after) &&
    !/[/.]/.test(after) &&
    !isWord(text[start - 1]) &&
    !/[/\\.$]/.test(text[start - 1] ?? "")
  );
}

function canClose(text: string, { start, end }: PromptRange): boolean {
  const before = text[start - 1];
  const after = text[end];
  if (isBlank(before) || before === "\\" || isWord(after) || after === "/") return false;
  return (
    !((after === "." || after === "(") && isWord(text[end + 1])) &&
    text.slice(end, end + 2) !== "()"
  );
}

/** Marks pair by equal length, or either part of a run of three (`***a** b*`). */
function pairs(open: number, close: number): boolean {
  return open === close || open === 3 || close === 3;
}

/** The open runs, with how many of each mark and length, to never scan for nothing. */
class OpenRuns {
  private readonly runs: Run[] = [];
  private readonly counts = new Map<string, number>();

  push(run: Run): void {
    this.runs.push(run);
    this.count(run, 1);
  }

  /** The nearest run `close` can end, dropping the ones left open inside it. */
  popFor(close: Run): Run | null {
    const length = close.end - close.start;
    if (![1, 2, 3].some((open) => pairs(open, length) && this.counts.get(`${close.char}${open}`))) {
      return null;
    }
    for (let run = this.runs.pop(); run; run = this.runs.pop()) {
      this.count(run, -1);
      if (run.char === close.char && pairs(run.end - run.start, length)) return run;
    }
    return null;
  }

  private count({ char, start, end }: Run, change: number): void {
    const key = `${char}${end - start}`;
    this.counts.set(key, (this.counts.get(key) ?? 0) + change);
  }
}

function markRuns(text: string, from: number, opaque: readonly PromptRange[]): Run[] {
  const ranges = opaque.toSorted((a, b) => a.start - b.start);
  const runs: Run[] = [];
  let next = 0;
  for (const match of text.matchAll(/(?:\*+|_+|~+)/g)) {
    const start = match.index;
    const end = start + match[0].length;
    while (next < ranges.length && ranges[next].end <= start) next++;
    const isOpaque = next < ranges.length && ranges[next].start < end;
    const char = match[0][0];
    const isMark = char === "~" ? match[0].length === 2 : match[0].length <= 3;
    if (start >= from && !isOpaque && isMark) runs.push({ char, start, end });
  }
  return runs;
}

/** The emphasis of `text` from `from` on, ignoring marks inside `opaque` ranges. */
export function emphasisPairs(
  text: string,
  from: number,
  opaque: readonly PromptRange[],
): EmphasisPair[] {
  const found: EmphasisPair[] = [];
  const openRuns = new OpenRuns();
  for (const run of markRuns(text, from, opaque)) {
    const close = { ...run };
    while (close.start < close.end && canClose(text, run)) {
      const open = openRuns.popFor(close);
      if (!open) break;
      const length = Math.min(2, open.end - open.start, close.end - close.start);
      const inner = { start: open.end, end: close.start };
      const isDunder =
        open.char === "_" && length === 2 && DUNDER_NAME.test(text.slice(inner.start, inner.end));
      if (!isDunder) {
        found.push({
          style: open.char === "~" ? "strike" : length === 2 ? "strong" : "em",
          open: { start: open.end - length, end: open.end },
          close: { start: close.start, end: close.start + length },
        });
      }
      if (open.end - length > open.start) openRuns.push({ ...open, end: open.end - length });
      close.start += length;
    }
    if (close.start === run.start && canOpen(text, run)) openRuns.push(run);
  }
  return found;
}
