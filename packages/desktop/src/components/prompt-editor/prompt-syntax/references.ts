import {
  parseConversationReferences,
  serializeConversationReference,
} from "../conversation-reference";
import { readFenceLine, splitInlineCode, type InlineCodeSpan, type PromptFence } from "./code";
import { parseFileMentions, serializeFileMention, trimSentenceEnd } from "./file-mentions";
import {
  PROMPT_REFERENCE_ATOM,
  type PromptReference,
  type PromptReferenceMatch,
  type PromptReferenceOptions,
} from "./types";

const COMMAND = /(?<=^|\s)([/$])([^\s/$`"'()[\]{}<>,;]+)(?=[\s,;)]|$)/g;
const COMMAND_AT_START = /^\/([A-Za-z_][\w-]*(?::[\w.-]+)*)(?=\s|$)/;
const FILESYSTEM_ROOTS = new Set(
  (
    "Applications Library System Users Volumes bin boot cores dev etc home lib media mnt nix " +
    "opt private proc root run sbin srv sys tmp usr var"
  ).split(" "),
);

/** The command a prompt opens with when no command list is at hand. */
function commandAtStart(text: string): PromptReferenceMatch[] {
  const match = COMMAND_AT_START.exec(text);
  if (!match || FILESYSTEM_ROOTS.has(match[1])) return [];
  const [raw, name] = match;
  return [{ reference: { kind: "command", name, trigger: "/" }, start: 0, end: raw.length, raw }];
}

function knownCommands(
  line: string,
  isFirstLine: boolean,
  isCommand: NonNullable<PromptReferenceOptions["isCommand"]>,
): PromptReferenceMatch[] {
  const matches: PromptReferenceMatch[] = [];
  for (const match of line.matchAll(COMMAND)) {
    const trigger = match[1] === "$" ? "$" : "/";
    const start = match.index;
    const atPromptStart = isFirstLine && start === 0;
    const name = [match[2], trimSentenceEnd(match[2])].find(
      (candidate) => candidate !== "" && isCommand(candidate, trigger, atPromptStart),
    );
    if (name === undefined) continue;
    matches.push({
      reference: { kind: "command", name, trigger },
      start,
      end: start + 1 + name.length,
      raw: `${trigger}${name}`,
    });
  }
  return matches;
}

function conversationsIn(line: string): PromptReferenceMatch[] {
  if (!line.includes("[@@")) return [];
  return parseConversationReferences(line).map(({ featureId, label, start, end }) => ({
    reference: { kind: "conversation", featureId, label },
    start,
    end,
    raw: line.slice(start, end),
  }));
}

/**
 * Ordered matches without those that start inside an earlier one, nor those
 * written around a token: it already is a reference, and they would replace it.
 */
function withoutOverlap(matches: PromptReferenceMatch[]): PromptReferenceMatch[] {
  let end = 0;
  return matches
    .toSorted((a, b) => a.start - b.start)
    .filter((match) => {
      if (match.start < end || match.raw.includes(PROMPT_REFERENCE_ATOM)) return false;
      end = match.end;
      return true;
    });
}

/** The references and inline code of one line outside any fenced block. */
export function readPromptLine(
  line: string,
  commands: readonly PromptReferenceMatch[] = [],
): { references: PromptReferenceMatch[]; code: InlineCodeSpan[] } {
  const found = withoutOverlap([...conversationsIn(line), ...parseFileMentions(line), ...commands]);
  const { code, kept } = splitInlineCode(line, found);
  return { references: kept, code };
}

/** Every reference of a prompt, in order, none inside inline or fenced code. */
export function parsePromptReferences(
  text: string,
  { isCommand }: PromptReferenceOptions = {},
): PromptReferenceMatch[] {
  const opening = isCommand ? [] : commandAtStart(text);
  if (!text.includes("@") && !(isCommand && /[/$]/.test(text))) return opening;
  const matches: PromptReferenceMatch[] = [];
  let fence: PromptFence | null = null;
  let offset = 0;
  for (const line of text.split("\n")) {
    const fenceLine = readFenceLine(line, fence);
    fence = fenceLine.next;
    if (fenceLine.kind === "outside") {
      const isFirstLine = offset === 0;
      const commands = isCommand
        ? knownCommands(line, isFirstLine, isCommand)
        : isFirstLine
          ? opening
          : [];
      for (const match of readPromptLine(line, commands).references) {
        matches.push({ ...match, start: match.start + offset, end: match.end + offset });
      }
    }
    offset += line.length + 1;
  }
  return matches;
}

/** A reference with its end missing, from its trigger to the final "…". */
const CUT_REFERENCE =
  /(?:^|\s+)(?:\[@@(?:(?!\]\(cadencr-conversation:feature\/\d+\)).)*|@"[^"]*|@[^\s"]*)…$/;

/**
 * The server clips a preview at a fixed length, which may fall inside a
 * reference: half of one reads as noise and no longer names anything.
 */
export function withoutCutReference(preview: string): string {
  return preview.endsWith("…") ? preview.replace(CUT_REFERENCE, "…") : preview;
}

/** The text an inserted reference sends. A parsed one is sent as its `raw`. */
export function serializePromptReference(reference: PromptReference): string {
  switch (reference.kind) {
    case "file":
      return serializeFileMention(reference);
    case "conversation":
      return serializeConversationReference(reference);
    case "command":
      return `${reference.trigger}${reference.name}`;
  }
}
