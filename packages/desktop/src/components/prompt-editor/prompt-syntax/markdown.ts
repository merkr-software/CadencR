import { readFenceLine, type InlineCodeSpan, type PromptFence } from "./code";
import { emphasisPairs } from "./emphasis";
import { trimSentenceEnd } from "./file-mentions";
import { readPromptLine } from "./references";
import { PROMPT_REFERENCE_ATOM, type PromptRange } from "./types";

/** How a span looks, in the order `styles` lists them. */
const PROMPT_SPAN_STYLES = [
  "reference",
  "mark",
  "bullet",
  "strong",
  "em",
  "strike",
  "code",
  "link",
  "url",
  "lang",
] as const;
export type PromptSpanStyle = (typeof PROMPT_SPAN_STYLES)[number];

/** The spans of a line, concatenated, are exactly that line. */
export interface PromptSpan {
  text: string;
  /** Empty for plain text; `["reference"]` alone for a reference or an atom. */
  styles: readonly PromptSpanStyle[];
}

type PromptLineBlock =
  | { kind: "text" | "quote" | "fence" | "fence-close" }
  | { kind: "heading"; level: number }
  /** `checked` is null for an item that is not a task. */
  | { kind: "list"; ordered: boolean; checked: boolean | null }
  | { kind: "fence-open"; language: string };

export type PromptLine = PromptLineBlock & {
  /** Characters before the line's own text: indentation, marker and its space. */
  prefixLength: number;
  /** The block still open after this line: pass it to the next line. */
  fence: PromptFence | null;
};

const HEADING = /^ {0,3}(#{1,6})[ \t]+(?=\S)/;
const LIST_ITEM = /^(\s*)(?:([-*+])|(\d{1,9})([.)]))(\s+)(\[[ xX]\](?=\s|$)\s*)?/;
const QUOTE = /^ {0,3}(?:>[ \t]?)+/;

/** The marker a list item opens with: its parts, concatenated, are its text. */
export interface PromptListMarker {
  indent: string;
  bullet: string | undefined;
  /** Set when `bullet` is not, with its `.` or `)` in `delimiter`. */
  number: string | undefined;
  delimiter: string;
  space: string;
  /** The box of a task and the space after it, or nothing. */
  box: string;
  length: number;
}

/** The marker `text` opens with, or `null` when it is no list item. */
export function readListMarker(text: string): PromptListMarker | null {
  const match = LIST_ITEM.exec(text);
  if (!match) return null;
  const [{ length }, indent, bullet, number, delimiter = "", space, box = ""] = match;
  return { indent, bullet, number, delimiter, space, box, length };
}

/** What a line is, given the fenced block open before it. Reads nothing else. */
export function classifyPromptLine(text: string, fence: PromptFence | null): PromptLine {
  const fenceLine = readFenceLine(text, fence);
  switch (fenceLine.kind) {
    case "open": {
      const { language, markEnd, next } = fenceLine;
      return { kind: "fence-open", language, prefixLength: markEnd, fence: next };
    }
    case "inside":
      return { kind: "fence", prefixLength: 0, fence: fenceLine.next };
    case "close":
      return { kind: "fence-close", prefixLength: text.length, fence: null };
    case "outside":
      return { ...classifyBlock(text), fence: null };
  }
}

function classifyBlock(text: string): PromptLineBlock & { prefixLength: number } {
  const heading = HEADING.exec(text);
  if (heading) {
    return { kind: "heading", level: heading[1].length, prefixLength: heading[0].length };
  }
  const item = readListMarker(text);
  if (item) {
    return {
      kind: "list",
      ordered: item.number !== undefined,
      checked: item.box === "" ? null : item.box[1] !== " ",
      prefixLength: item.length,
    };
  }
  const quote = QUOTE.exec(text);
  if (quote) return { kind: "quote", prefixLength: quote[0].length };
  return { kind: "text", prefixLength: 0 };
}

const bit = (style: PromptSpanStyle): number => 1 << PROMPT_SPAN_STYLES.indexOf(style);
const MARK = bit("mark");
const REFERENCE = bit("reference");

/** The styles of each character of a line, as bits. */
class StyledLine {
  private readonly bits: Uint16Array;

  constructor(readonly text: string) {
    this.bits = new Uint16Array(text.length);
  }

  add({ start, end }: PromptRange, style: number): void {
    for (let index = start; index < end; index++) this.bits[index] |= style;
  }

  set({ start, end }: PromptRange, style: number): void {
    this.bits.fill(style, start, end);
  }

  /** Adds `style` over ranges that may nest, writing each character once. */
  addUnion(ranges: readonly PromptRange[], style: number): void {
    let written = 0;
    for (const { start, end } of ranges.toSorted((a, b) => a.start - b.start)) {
      this.add({ start: Math.max(start, written), end }, style);
      written = Math.max(written, end);
    }
  }

  /** Runs of one style; `isolated` ranges never join their neighbours. */
  spans(isolated: readonly PromptRange[]): PromptSpan[] {
    const edges = new Set(isolated.flatMap(({ start, end }) => [start, end]));
    const spans: PromptSpan[] = [];
    let start = 0;
    for (let index = 1; index <= this.text.length; index++) {
      const isEdge = index === this.text.length || edges.has(index);
      if (!isEdge && this.bits[index] === this.bits[start]) continue;
      const bits = this.bits[start];
      spans.push({
        text: this.text.slice(start, index),
        styles: PROMPT_SPAN_STYLES.filter((style) => bits & bit(style)),
      });
      start = index;
    }
    return spans;
  }
}

/** The styled spans of `text`, which `line` classifies. */
export function promptLineSpans(text: string, line: PromptLine): PromptSpan[] {
  const styled = new StyledLine(text);
  const prefix = { start: 0, end: line.prefixLength };
  const references = atomsIn(text);
  switch (line.kind) {
    case "fence":
      break;
    case "fence-close":
      styled.add(prefix, MARK);
      break;
    case "fence-open":
      styled.add(prefix, MARK);
      styled.add({ start: prefix.end, end: text.length }, bit("lang"));
      break;
    default:
      references.push(...styleInline(styled, prefix.end));
      styled.set(prefix, line.kind === "list" ? bit("bullet") : MARK);
  }
  for (const reference of references) styled.set(reference, REFERENCE);
  return styled.spans(references);
}

function atomsIn(text: string): PromptRange[] {
  const atoms: PromptRange[] = [];
  let start = text.indexOf(PROMPT_REFERENCE_ATOM);
  for (; start !== -1; start = text.indexOf(PROMPT_REFERENCE_ATOM, start + 1)) {
    atoms.push({ start, end: start + 1 });
  }
  return atoms;
}

/** Styles everything from `from` on, and returns the references written there. */
function styleInline(styled: StyledLine, from: number): PromptRange[] {
  const { text } = styled;
  const { references, code } = readPromptLine(text);
  const opaque: PromptRange[] = [...references];
  for (const span of code) {
    styleCode(styled, span);
    opaque.push(span);
  }
  const taken = opaque.toSorted((a, b) => a.start - b.start);
  opaque.push(...styleLinks(styled, taken));
  const pairs = emphasisPairs(text, from, opaque);
  for (const style of ["strong", "em", "strike"] as const) {
    const contents = pairs
      .filter((pair) => pair.style === style)
      .map(({ open, close }) => ({ start: open.end, end: close.start }));
    styled.addUnion(contents, bit(style));
  }
  for (const { open, close } of pairs) {
    styled.add(open, MARK);
    styled.add(close, MARK);
  }
  return references;
}

function styleCode(styled: StyledLine, { start, end, ticks }: InlineCodeSpan): void {
  styled.add({ start, end }, bit("code"));
  styled.add({ start, end: start + ticks }, MARK);
  styled.add({ start: end - ticks, end }, MARK);
}

/** `[text](target "title")` or a bare address. */
const LINK =
  /(?<![\w\])\\])(!?\[)([^[\]]+)\]\((<[^<>]*>|[^\s()<>]+(?:\([^\s()]*\)[^\s()]*)*)(?:\s+"[^"]*")?\)|(?<!\w)https?:\/\/[^\s`\uFFFC]+/g;

/** Styles the links outside `taken`, and returns what emphasis must not read in them. */
function styleLinks(styled: StyledLine, taken: readonly PromptRange[]): PromptRange[] {
  const opaque: PromptRange[] = [];
  let next = 0;
  for (const match of styled.text.matchAll(LINK)) {
    const [full, open, label] = match;
    const start = match.index;
    while (next < taken.length && taken[next].end <= start) next++;
    if (next < taken.length && taken[next].start <= start) continue;
    if (open === undefined) {
      const address = { start, end: start + trimSentenceEnd(full).length };
      styled.add(address, bit("link"));
      opaque.push(address);
      continue;
    }
    const labelStart = start + open.length;
    const target = { start: labelStart + label.length, end: start + full.length };
    styled.add({ start, end: labelStart }, MARK);
    styled.add({ start: labelStart, end: target.start }, bit("link"));
    styled.add(target, MARK);
    styled.add({ start: target.start + 2, end: target.end - 1 }, bit("url"));
    opaque.push(target);
  }
  return opaque;
}
