import type { PluginPullFile } from "@cadencr/tab-sdk/api";
import { numberOn, parsePatch, type DiffHunk, type DiffSide } from "@cadencr/tab-kit/diff";

const parsed = new WeakMap<PluginPullFile, DiffHunk[]>();

/** A file's hunks, read once. */
export function hunksOf(file: PluginPullFile): DiffHunk[] {
  const known = parsed.get(file);
  if (known) return known;
  const hunks = parsePatch(file.patch ?? "");
  parsed.set(file, hunks);
  return hunks;
}

const SIGNS = { context: " ", add: "+", del: "-" } as const;

/** A patch of the last `count` lines of a hunk. */
export function tailOf(patch: string, count: number): string {
  const lines = parsePatch(patch).at(-1)?.lines.slice(-count) ?? [];
  if (lines.length === 0) return "";
  const range = (side: DiffSide): string => {
    const numbers = lines.flatMap((line) => numberOn(line, side) ?? []);
    return `${numbers[0] ?? 0},${numbers.length}`;
  };
  return [
    `@@ -${range("old")} +${range("new")} @@`,
    ...lines.map(({ kind, text }) => `${SIGNS[kind]}${text}`),
  ].join("\n");
}
