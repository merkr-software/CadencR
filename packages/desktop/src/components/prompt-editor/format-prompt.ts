import {
  $createTextNode,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  $isTextNode,
  type LexicalNode,
  type RangeSelection,
} from "lexical";
import { $createMarkdownTextNode, $isMarkdownTextNode, sameStyles } from "./nodes/MarkdownTextNode";
import { $createReferenceNode } from "./nodes/create-reference-node";
import {
  $isPromptLineNode,
  PLAIN_LINE,
  PromptLineNode,
  type PromptLineFormat,
} from "./nodes/PromptLineNode";
import { $isShellCommandPrefixNode } from "./nodes/ShellCommandPrefixNode";
import { withPickedFiles } from "./picked-files";
import type { PromptEditorSyntax } from "./prompt-command-syntax";
import {
  $contentNodes,
  $offsetOfPoint,
  $placePoint,
  $readLine,
  type LineContent,
} from "./prompt-line-content";
import { plainRuns, promptLineFormat, styledRuns, type StyledRun } from "./prompt-line-style";
import { withSingleMarker } from "./repeated-marker";
import { parsePromptReferences, PROMPT_REFERENCE_ATOM, type PromptFence } from "./prompt-syntax";

export interface FormatOptions {
  syntax: PromptEditorSyntax;
  /**
   * Also turns the reference the caret touches into a token: right for text that
   * was pasted or restored, wrong while it is being typed.
   */
  rebuild: boolean;
}

interface Caret {
  selection: RangeSelection;
  anchor: number | null;
  focus: number | null;
}

/** Whether the prompt is a shell command, which holds no markdown and makes no token. */
export function $isShellPrompt({
  shellCommands,
}: Pick<PromptEditorSyntax, "shellCommands">): boolean {
  const line = $getRoot().getFirstChild();
  const first = $isElementNode(line) ? line.getFirstChild() : null;
  if ($isShellCommandPrefixNode(first)) return true;
  return shellCommands && $isTextNode(first) && first.getTextContent().startsWith("!");
}

/** Formats every line: text that was just written, or a change of syntax. */
export function $formatPrompt(options: FormatOptions): void {
  for (const line of $getRoot().getChildren()) {
    if ($isPromptLineNode(line)) $formatLine(line, options);
  }
}

/**
 * Formats a line, then the next ones for as long as a fence that opened or
 * closed changes them. Text, caret and selection stay what they are.
 */
export function $formatFrom(start: PromptLineNode, options: FormatOptions): void {
  let line: LexicalNode | null = start;
  while ($isPromptLineNode(line)) {
    const before = line.getLineFormat().line.fence;
    $formatLine(line, options);
    if (sameFence(before, line.getLineFormat().line.fence)) return;
    line = line.getNextSibling();
  }
}

function sameFence(a: PromptFence | null, b: PromptFence | null): boolean {
  return a?.marker === b?.marker && a?.length === b?.length;
}

function $formatLine(line: PromptLineNode, options: FormatOptions): void {
  const caret = $caretIn(line);
  let content = $readLine(line);
  if (content.text.includes("\n")) {
    // One line is one paragraph. The lines made here are formatted as new nodes.
    content = $splitLine(line, content, caret);
  }
  const isShell = $isShellPrompt(options.syntax);
  const previous = line.getPreviousSibling();
  const fence = $isPromptLineNode(previous) ? previous.getLineFormat().line.fence : null;
  const written = content;
  if (!isShell && fence === null) {
    content = $mergeRepeatedMarker(line, content, caret, options);
    content = $tokenize(content, caret, previous === null, options);
  }
  const format = isShell ? PLAIN_LINE : promptLineFormat(content.text, fence);
  if (!sameFormat(format, line.getLineFormat())) line.setLineFormat(format);
  const runs = isShell
    ? plainRuns(content)
    : styledRuns(content, format.line, caret && collapsedOffset(caret));
  if ($setRuns(line, runs, content) || content !== written) $restoreCaret(line, caret);
}

function sameFormat(a: PromptLineFormat, b: PromptLineFormat): boolean {
  return (
    a.hang === b.hang &&
    a.line.kind === b.line.kind &&
    a.line.prefixLength === b.line.prefixLength &&
    sameFence(a.line.fence, b.line.fence)
  );
}

function $caretIn(line: PromptLineNode): Caret | null {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return null;
  const anchor = $offsetOfPoint(line, selection.anchor);
  const focus = $offsetOfPoint(line, selection.focus);
  return anchor === null && focus === null ? null : { selection, anchor, focus };
}

function collapsedOffset({ anchor, focus }: Caret): number | null {
  return anchor === focus ? anchor : null;
}

function $restoreCaret(line: PromptLineNode, caret: Caret | null): void {
  if (caret === null) return;
  if (caret.anchor !== null) $placePoint(line, caret.anchor, caret.selection.anchor);
  if (caret.focus !== null) $placePoint(line, caret.focus, caret.selection.focus);
}

/** Moves what follows the first line break to lines of its own. */
function $splitLine(line: PromptLineNode, content: LineContent, caret: Caret | null): LineContent {
  const lines: { node: PromptLineNode; start: number; end: number }[] = [];
  let last = line;
  let start = 0;
  for (const text of content.text.split("\n")) {
    const end = start + text.length;
    const nodes = $contentNodes(content, start, end);
    if (start === 0) {
      line.splice(0, line.getChildrenSize(), nodes);
    } else {
      const next = new PromptLineNode();
      last.insertAfter(next, false);
      next.append(...nodes);
      last = next;
    }
    lines.push({ node: last, start, end });
    start = end + 1;
  }
  for (const side of ["anchor", "focus"] as const) {
    const offset = caret?.[side] ?? null;
    if (caret === null || offset === null) continue;
    const target = lines.find(({ end }) => offset <= end) ?? lines[lines.length - 1];
    $placePoint(target.node, offset - target.start, caret.selection[side]);
    if (target.node !== line) caret[side] = null;
  }
  return $readLine(line);
}

/** Leaves one marker where a list wrote one and another was typed by habit. */
function $mergeRepeatedMarker(
  line: PromptLineNode,
  content: LineContent,
  caret: Caret | null,
  { rebuild }: FormatOptions,
): LineContent {
  const marker = line.getWrittenMarker();
  if (marker === null || content.text === marker) return content;
  const isTyped = !rebuild && caret !== null && collapsedOffset(caret) === content.text.length;
  const merged = isTyped ? withSingleMarker(content.text, marker) : null;
  // Text that was not typed stays as it is, whatever is typed after it.
  if (merged || rebuild) line.setWrittenMarker(merged?.written ?? null);
  if (!merged || !caret) return content;
  caret.anchor = caret.focus = merged.text.length;
  return { text: merged.text, atoms: content.atoms };
}

/**
 * Replaces the references written in `content` with nodes, and moves the caret's
 * offsets along. Returns `content` itself when there is none.
 */
function $tokenize(
  content: LineContent,
  caret: Caret | null,
  isFirstLine: boolean,
  { syntax, rebuild }: FormatOptions,
): LineContent {
  const { text } = content;
  if (!/[@/$]/.test(text)) return content;
  const found = parsePromptReferences(text, {
    isCommand: (name, trigger, atStart) => syntax.isCommand(name, trigger, atStart && isFirstLine),
  });
  const matches = withPickedFiles(text, found).filter(
    ({ start, end }) => rebuild || !isTouched(text, start, end, caret),
  );
  if (matches.length === 0) return content;

  const atoms = new Map<number, LexicalNode>();
  let written = "";
  let read = 0;
  const keep = (end: number): void => {
    for (const [offset, atom] of content.atoms) {
      if (offset >= read && offset < end) atoms.set(written.length + offset - read, atom);
    }
    written += text.slice(read, end);
    read = end;
  };
  const moved = { anchor: caret?.anchor ?? null, focus: caret?.focus ?? null };
  for (const match of matches) {
    keep(match.start);
    for (const side of ["anchor", "focus"] as const) {
      const offset = caret?.[side] ?? null;
      if (offset === null || offset <= match.start) continue;
      const afterMatch = Math.max(0, offset - match.end);
      moved[side] = written.length + 1 + afterMatch;
    }
    atoms.set(written.length, $createReferenceNode(match));
    written += PROMPT_REFERENCE_ATOM;
    read = match.end;
  }
  keep(text.length);
  if (caret) Object.assign(caret, moved);
  return { text: written, atoms };
}

/** Whether the caret is still in the word a reference ends: it may be growing. */
function isTouched(text: string, start: number, end: number, caret: Caret | null): boolean {
  if (caret === null) return false;
  const rest = text.slice(end).search(/\s/);
  const wordEnd = rest === -1 ? text.length : end + rest;
  return [caret.anchor, caret.focus].some(
    (offset) => offset !== null && offset >= start && offset <= wordEnd,
  );
}

function matchesRun(node: LexicalNode, run: StyledRun, content: LineContent): boolean {
  const atom = content.atoms.get(run.start);
  if (atom) return node.is(atom);
  if (!$isTextNode(node) || node.getTextContent() !== run.text) return false;
  return hasStyles(node, run);
}

function hasStyles(node: LexicalNode, run: StyledRun): boolean {
  return $isMarkdownTextNode(node)
    ? sameStyles(node.getStyles(), run.styles)
    : run.styles.length === 0 && node.getType() === "text";
}

/**
 * Gives the line one node per run, and returns whether that changed anything.
 * Nodes that already fit are left alone: replacing the one a phone's keyboard is
 * writing in resets its autocorrection.
 */
function $setRuns(line: PromptLineNode, runs: StyledRun[], content: LineContent): boolean {
  const children = line.getChildren();
  let first = 0;
  while (
    first < runs.length &&
    first < children.length &&
    matchesRun(children[first], runs[first], content)
  ) {
    first++;
  }
  let last = 0;
  while (
    last < runs.length - first &&
    last < children.length - first &&
    matchesRun(children[children.length - 1 - last], runs[runs.length - 1 - last], content)
  ) {
    last++;
  }
  if (first === runs.length && first === children.length) return false;
  const replaced = children.slice(first, children.length - last);
  const reusable = replaced.filter((node) => $isTextNode(node));
  const nodes = runs.slice(first, runs.length - last).map((run) => {
    const atom = content.atoms.get(run.start);
    if (atom) return atom;
    const index = reusable.findIndex((node) => hasStyles(node, run));
    if (index === -1) {
      return run.styles.length === 0
        ? $createTextNode(run.text)
        : $createMarkdownTextNode(run.text, run.styles);
    }
    const [node] = reusable.splice(index, 1);
    return node.getTextContent() === run.text ? node : node.setTextContent(run.text);
  });
  line.splice(first, replaced.length, nodes);
  return true;
}
