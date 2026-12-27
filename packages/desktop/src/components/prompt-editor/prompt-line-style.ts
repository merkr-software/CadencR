import type { PromptLineFormat } from "./nodes/PromptLineNode";
import type { LineContent } from "./prompt-line-content";
import {
  classifyPromptLine,
  promptLineSpans,
  type PromptFence,
  type PromptLine,
  type PromptSpanStyle,
} from "./prompt-syntax";

/** Text of one look, or one atom. */
export interface StyledRun {
  start: number;
  text: string;
  styles: readonly PromptSpanStyle[];
}

/**
 * Widths in `em` of what markers are made of, in the interface font. Wrapped
 * lines align after the marker without measuring it: a layout read per key
 * would cost more than the pixel this estimate can be off.
 */
const MARKER_WIDTHS: Readonly<Record<string, number>> = {
  ".": 0.27,
  ")": 0.39,
  "[": 0.39,
  "]": 0.39,
  x: 0.55,
  "\t": 1.08,
};
const SPACE_WIDTH = 0.27;
/** Digits, `-`, `*`, `+` and `>`. */
const CHARACTER_WIDTH = 0.65;

function markerWidth(marker: string): number {
  let width = 0;
  for (const char of marker) {
    width += MARKER_WIDTHS[char] ?? (/\s/.test(char) ? SPACE_WIDTH : CHARACTER_WIDTH);
  }
  return Math.round(width * 100) / 100;
}

export function promptLineFormat(text: string, fence: PromptFence | null): PromptLineFormat {
  const line = classifyPromptLine(text, fence);
  const hasHang = line.kind === "list" || line.kind === "quote";
  return { line, hang: hasHang ? markerWidth(text.slice(0, line.prefixLength)) : 0 };
}

/** The `@`, `/` or `$` query the caret ends: a picker reads it from one node. */
const OPEN_QUERY = /(?:^|\s)(@@.*|[@/$]\S*)$/;

function openQuery(text: string, caret: number): { start: number; end: number } | null {
  const query = OPEN_QUERY.exec(text.slice(0, caret))?.[1];
  if (query === undefined) return null;
  const rest = text.slice(caret).search(/\s/);
  return { start: caret - query.length, end: rest === -1 ? text.length : caret + rest };
}

/** How `content` is drawn, with `caret` the offset of a collapsed selection in it. */
export function styledRuns(
  content: LineContent,
  line: PromptLine,
  caret: number | null,
): StyledRun[] {
  const { text, atoms } = content;
  const query = caret === null || line.fence ? null : openQuery(text, caret);
  const runs: StyledRun[] = [];
  let start = 0;
  for (const span of promptLineSpans(text, line)) {
    const end = start + span.text.length;
    const isPlain =
      span.styles[0] === "reference" ||
      (query !== null && start < query.end && query.start < end && !span.styles.includes("code"));
    const styles = isPlain ? [] : span.styles;
    const previous = runs.at(-1);
    const joins =
      previous !== undefined &&
      !atoms.has(start) &&
      !atoms.has(previous.start) &&
      styles.length === 0 &&
      previous.styles.length === 0;
    if (joins) previous.text += span.text;
    else runs.push({ start, text: span.text, styles });
    start = end;
  }
  return runs;
}

/** The runs of a line that is no markdown: its text as it is, between its atoms. */
export function plainRuns({ text, atoms }: LineContent): StyledRun[] {
  const runs: StyledRun[] = [];
  let start = 0;
  for (const offset of [...atoms.keys(), text.length]) {
    if (offset > start) runs.push({ start, text: text.slice(start, offset), styles: [] });
    if (atoms.has(offset)) runs.push({ start: offset, text: text[offset], styles: [] });
    start = offset + 1;
  }
  return runs;
}
