export function splitLines(text: string): string[] {
  return text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
}

/**
 * Where line `line` (0-based) of `before` is in `after`, a later version of
 * the same file; `null` unless there is exactly one answer. The `count` lines
 * that start there must be the same in both.
 *
 * Lines above the first change stay, lines below the last one shift with it.
 * A line that could be either was repeated, and gives nothing. Nor does a line
 * between the two: the same text there can be another element's.
 */
export function relocateLine(
  before: string,
  after: string,
  line: number,
  count = 1,
): number | null {
  const old = splitLines(before);
  if (line < 0 || line >= old.length) return null;
  if (before === after) return line;
  const now = splitLines(after);
  const found = candidate(old, now, line);
  return found !== null && sameLines(old, now, line, found, count) ? found : null;
}

function candidate(old: string[], now: string[], line: number): number | null {
  const shorter = Math.min(old.length, now.length);
  let head = 0;
  while (head < shorter && old[head] === now[head]) head++;
  if (head === old.length && head === now.length) return line; // only line endings differ
  let tail = 0;
  while (tail < shorter && old[old.length - 1 - tail] === now[now.length - 1 - tail]) tail++;

  const shifted = line + now.length - old.length;
  const above = line < head;
  const below = line >= old.length - tail;
  if (above && below) return null;
  if (above) return line < now.length - tail ? line : null;
  if (below) return shifted >= head ? shifted : null;

  return null;
}

export function sameLines(
  old: string[],
  now: string[],
  from: number,
  to: number,
  count: number,
): boolean {
  for (let i = 0; i < count; i++) if (old[from + i] !== now[to + i]) return false;
  return true;
}
