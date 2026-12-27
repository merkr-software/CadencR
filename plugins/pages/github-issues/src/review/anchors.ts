import type { PluginPullThread } from "@cadencr/tab-sdk/api";
import type { DiffSide } from "@cadencr/tab-kit/diff";

import type { Target } from "./DraftCard";
import type { DraftComment } from "./draft";
import type { PlacedFinding } from "./usePlacedFindings";

/** Something written about lines. */
export type Note =
  | { kind: "thread"; id: string; thread: PluginPullThread }
  | { kind: "finding"; id: string; finding: PlacedFinding }
  | { kind: "draft"; id: string; draft: DraftComment }
  | { kind: "new"; id: string; target: Target };

/** What was written about one file. */
export interface FileNotes {
  threads: PluginPullThread[];
  findings: PlacedFinding[];
  drafts: DraftComment[];
}

export const NO_NOTES: FileNotes = { threads: [], findings: [], drafts: [] };

export type Anchor = `${DiffSide} ${number}`;
export const anchorOf = (side: DiffSide, line: number): Anchor => `${side} ${line}`;

export function placeOfAnchor(anchor: Anchor): { side: DiffSide; line: number } {
  const [side, line] = anchor.split(" ");
  return { side: side === "old" ? "old" : "new", line: Number(line) };
}

export interface Anchored {
  at: Map<Anchor, Note[]>;
  /** About lines that are not on screen: shown above the file. */
  adrift: Note[];
}

/** Puts each note under its last line, when that line is drawn. */
export function anchored(
  notes: FileNotes,
  target: Target | null,
  isDrawn: (anchor: Anchor) => boolean,
): Anchored {
  const result: Anchored = { at: new Map(), adrift: [] };
  const add = (note: Note, side: DiffSide, line: number | null | undefined): void => {
    const anchor = line == null ? null : anchorOf(side, line);
    if (anchor === null || !isDrawn(anchor)) result.adrift.push(note);
    else result.at.set(anchor, [...(result.at.get(anchor) ?? []), note]);
  };
  for (const thread of notes.threads)
    add(
      { kind: "thread", id: thread.id, thread },
      thread.side,
      thread.outdated ? null : thread.line,
    );
  for (const finding of notes.findings)
    add(
      { kind: "finding", id: `finding ${finding.id}`, finding },
      finding.side,
      finding.text === null ? null : finding.line,
    );
  for (const draft of notes.drafts)
    add({ kind: "draft", id: draft.id, draft }, draft.side, draft.lost ? null : draft.line);
  if (target) add({ kind: "new", id: "new", target }, target.side, target.line);
  return result;
}

/** Everything written about the pull request, by file. */
export function notesByFile(
  threads: PluginPullThread[],
  findings: PlacedFinding[],
  drafts: DraftComment[],
): Map<string, FileNotes> {
  const files = new Map<string, FileNotes>();
  const of = (path: string): FileNotes => {
    const known = files.get(path);
    if (known) return known;
    const made: FileNotes = { threads: [], findings: [], drafts: [] };
    files.set(path, made);
    return made;
  };
  for (const thread of threads) of(thread.path).threads.push(thread);
  for (const finding of findings) of(finding.path).findings.push(finding);
  for (const draft of drafts) of(draft.path).drafts.push(draft);
  return files;
}
