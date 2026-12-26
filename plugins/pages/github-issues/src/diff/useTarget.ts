import { useCallback, useMemo } from "react";
import { textAt, type DiffHunk, type DiffRange } from "@cadencr/tab-kit/diff";

import { keptByName } from "@/lib/shared";
import { anchorOf, type Anchor } from "@/review/anchors";
import type { Target } from "@/review/DraftCard";

/** The lines a new comment is about, in one file. */
export interface TargetState {
  target: Target | null;
  picked: DiffRange | null;
  /** Whether GitHub takes one comment on these lines. */
  canPick: (range: DiffRange) => boolean;
  pick: (range: DiffRange) => void;
  clear: () => void;
  isInDiff: (anchor: Anchor) => boolean;
}

/** Leaving the changes a moment keeps the box open, on the same commit. */
const useKeptTarget = keptByName<Target | null>(null);

export function useTarget(
  { name, path }: { name: string; path: string },
  /** What is on screen. */
  hunks: DiffHunk[],
  /** Everything the pull request changes in it: GitHub takes comments on nothing else. */
  whole: DiffHunk[],
  /** The old side is not the base: its lines take no comment. */
  partial: boolean,
): TargetState {
  const [target, setTarget] = useKeptTarget(name);
  const shown = useMemo(() => hunkByAnchor(hunks), [hunks]);
  const commentable = useMemo(() => hunkByAnchor(whole), [whole]);
  const canPick = useCallback(
    ({ side, from, to }: DiffRange) => {
      const hunk = commentable.get(anchorOf(side, from));
      if (hunk === undefined || (partial && side === "old")) return false;
      return commentable.get(anchorOf(side, to)) === hunk;
    },
    [commentable, partial],
  );
  const pick = useCallback(
    ({ side, from, to }: DiffRange) =>
      setTarget({
        path,
        side,
        line: to,
        startLine: from === to ? null : from,
        text: textAt(whole, side, from, to),
      }),
    [path, setTarget, whole],
  );
  return {
    target,
    picked: target && {
      side: target.side,
      from: target.startLine ?? target.line,
      to: target.line,
    },
    canPick,
    pick,
    clear: () => setTarget(null),
    isInDiff: (anchor) => shown.has(anchor),
  };
}

/** Which hunk each line is in. */
function hunkByAnchor(hunks: DiffHunk[]): Map<Anchor, number> {
  const found = new Map<Anchor, number>();
  hunks.forEach(({ lines }, index) => {
    for (const line of lines) {
      if (line.new !== null) found.set(anchorOf("new", line.new), index);
      if (line.old !== null) found.set(anchorOf("old", line.old), index);
    }
  });
  return found;
}
