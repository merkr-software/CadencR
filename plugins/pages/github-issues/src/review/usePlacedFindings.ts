import { useMemo } from "react";
import { useQueries } from "@tanstack/react-query";
import type { PluginPullFile, PullFinding } from "@cadencr/tab-sdk/api";
import { textAt, type DiffHunk } from "@cadencr/tab-kit/diff";

import { hunksOf } from "@/diff/hunks";
import { asPageError, type PageError } from "@/lib/errors";
import { fileTextOf, type PullRef } from "@/pulls/queries";
import { found } from "./draft";

/** A finding with its lines as they are numbered on the commit on screen. */
export interface PlacedFinding extends PullFinding {
  /** Those lines; `null` when the pull request's diff does not hold them. */
  text: string | null;
  /** Its lines are still being looked for. */
  settling: boolean;
}

/**
 * An agent counts lines on the commit it read. Once there are others, each
 * finding is put where the same lines are now, or on none.
 */
export function usePlacedFindings(
  pull: PullRef,
  headSha: string,
  findings: PullFinding[],
  /** The pull request's whole diff, as far as it was read. */
  files: Map<string, PluginPullFile>,
): { findings: PlacedFinding[]; error: PageError | null; retry: () => void } {
  const open = useMemo(() => findings.filter(({ status }) => status === "open"), [findings]);
  const wanted = useMemo(() => {
    const older = open.filter((one) => one.head_sha !== headSha && files.has(one.path));
    return [...new Map(older.map((one) => [nameOf(one), one])).values()];
  }, [files, headSha, open]);
  const results = useQueries({
    queries: wanted.map(({ path, head_sha }) => fileTextOf(pull, path, head_sha)),
  });
  const read = results.map(({ data }) => data);
  const placed = useMemo(() => {
    const lines = new Map(wanted.map((one, index) => [nameOf(one), read[index]]));
    return open.map((finding) => {
      const file = files.get(finding.path);
      const hunks = file ? hunksOf(file) : [];
      if (finding.head_sha === headSha) return onScreen(finding, hunks);
      const before = lines.get(nameOf(finding));
      const settling = file !== undefined && before === undefined;
      return { ...followed(finding, before ? linesIn(before) : null, hunks), settling };
    });
    // The answers themselves, not the array made on each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, headSha, open, wanted, ...read]);
  const failed = results.filter(({ error }) => error);
  return {
    findings: placed,
    error: failed[0] ? asPageError(failed[0].error) : null,
    retry: () => failed.forEach((result) => void result.refetch()),
  };
}

const linesIn = (text: string): string[] => text.replace(/\r?\n$/, "").split(/\r?\n/);
const nameOf = ({ head_sha, path }: PullFinding): string => `${head_sha} ${path}`;
const startOf = ({ start_line, line }: PullFinding): number => start_line ?? line;

const onScreen = (finding: PullFinding, hunks: DiffHunk[]): PlacedFinding => ({
  ...finding,
  text: textAt(hunks, finding.side, startOf(finding), finding.line),
  settling: false,
});

/** `before`: the file as the agent read it. */
export function followed(
  finding: PullFinding,
  before: string[] | null,
  hunks: DiffHunk[],
): Omit<PlacedFinding, "settling"> {
  const { side, line } = finding;
  const startLine = finding.start_line ?? null;
  const read = before?.slice(startOf(finding) - 1, line) ?? [];
  // The old side is another file: that of the base, which was not read.
  const known = side === "new" && read.length === line - startOf(finding) + 1;
  const text = known ? read.join("\n") : null;
  const now = found({ side, line, startLine, text }, hunks);
  return now
    ? { ...finding, line: now.line, start_line: now.startLine, text }
    : { ...finding, text: null };
}
