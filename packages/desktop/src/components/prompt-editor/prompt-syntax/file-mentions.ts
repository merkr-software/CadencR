import { filePosition } from "../file-reference";
import { isKnownFileName } from "../file-reference-extensions";
import type { FileReference, PromptReferenceMatch } from "./types";

export interface FileMentionMatch extends PromptReferenceMatch {
  reference: FileReference;
}

// `@"a path.ts"`, or `@path` up to a blank, a backtick, or the next mention of a
// comma-separated list. Every alternative consumes what it scans, so a hostile
// line costs one pass.
const FILE_MENTION = /(?<=^|[\s([{<"'“‘«])@(?:"([^"\r\n]+)"|((?:(?![,;]@)[^\s`])+))/g;
/** `:12`, `:12:3`, `#L12`, `#L12C3`, each with an optional end (`:12-20`, `#L12-L20`). */
const POSITION =
  /(?::(\d{1,9})(?::(\d{1,9}))?(?:-\d{1,9}(?::\d{1,9})?)?|#[Ll](\d{1,9})(?:[Cc:](\d{1,9}))?(?:-[Ll]?\d{1,9}(?:[Cc:]\d{1,9})?)?)$/;
const POSITION_PREFIX = new RegExp(`^${POSITION.source.slice(0, -1)}(?![\\w/])`);
const POSSESSIVE = /['’]s$/;
const TRAILING_PUNCTUATION = new Set(".,;:!?…\"'“”‘’»*_~|");
const OPENING_BRACKETS: Readonly<Record<string, string>> = {
  ")": "(",
  "]": "[",
  "}": "{",
  ">": "<",
};

/**
 * `token` without the sentence around it: its trailing punctuation, and the
 * closing brackets it did not open (`(see @a.ts)`, but `app/(group)/page.tsx`).
 */
export function trimSentenceEnd(token: string): string {
  const unopened = new Map<string, number>();
  for (const [close, open] of Object.entries(OPENING_BRACKETS)) {
    unopened.set(close, countOf(token, close) - countOf(token, open));
  }
  let end = token.length;
  for (; end > 0; end--) {
    const last = token[end - 1];
    if (TRAILING_PUNCTUATION.has(last)) continue;
    const extra = unopened.get(last) ?? 0;
    if (extra <= 0) break;
    unopened.set(last, extra - 1);
  }
  return token.slice(0, end);
}

function countOf(text: string, char: string): number {
  return text.split(char).length - 1;
}

function readPosition(match: RegExpExecArray | null): { line?: number; col?: number } {
  return filePosition(match?.[1] ?? match?.[3], match?.[2] ?? match?.[4]);
}

/** The file `written` names (a path and an optional position), or `null`. */
function readFile(written: string): FileReference | null {
  const position = POSITION.exec(written);
  const path = position ? written.slice(0, position.index) : written;
  // `@@name` is a conversation being typed; `@@types/a.d.ts` is in a folder named `@types`.
  if (path.startsWith("@") && !path.includes("/")) return null;
  const isDir = path.endsWith("/");
  if (isDir ? /^\/+$/.test(path) : !isKnownFileName(path.slice(path.lastIndexOf("/") + 1))) {
    return null;
  }
  return { kind: "file", path, isDir, ...readPosition(position) };
}

function readUnquoted(token: string): { reference: FileReference; length: number } | null {
  const trimmed = trimSentenceEnd(token);
  const written = trimmed.replace(POSSESSIVE, "");
  const reference = readFile(written);
  return reference && { reference, length: written.length };
}

function readQuoted(
  quoted: string,
  after: string,
): { reference: FileReference; length: number } | null {
  const reference = readFile(quoted);
  if (!reference) return null;
  const quotedLength = quoted.length + 2;
  const position = reference.line === undefined ? POSITION_PREFIX.exec(after) : null;
  return {
    reference: { ...reference, ...readPosition(position) },
    length: quotedLength + (position?.[0].length ?? 0),
  };
}

/** Longest position suffix read after a closing quote. */
const POSITION_WINDOW = 48;

/** Every `@path` of `text`, in order, code included: callers know what is code. */
export function parseFileMentions(text: string): FileMentionMatch[] {
  const matches: FileMentionMatch[] = [];
  if (!text.includes("@")) return matches;
  for (const match of text.matchAll(FILE_MENTION)) {
    const [full, quoted, token] = match;
    const start = match.index;
    const after = start + full.length;
    const read =
      quoted === undefined
        ? readUnquoted(token)
        : readQuoted(quoted, text.slice(after, after + POSITION_WINDOW));
    if (!read) continue;
    const end = start + 1 + read.length;
    matches.push({ reference: read.reference, start, end, raw: text.slice(start, end) });
  }
  return matches;
}

/** `@path`, quoted only when the path holds whitespace: the form Claude Code reads. */
export function serializeFileMention({ path, line, col }: FileReference): string {
  const position = line === undefined ? "" : col === undefined ? `#L${line}` : `:${line}:${col}`;
  const written = `${path}${position}`;
  return /\s/.test(path) ? `@"${written}"` : `@${written}`;
}
