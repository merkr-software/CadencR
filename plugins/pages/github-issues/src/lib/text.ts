/** `1 file`, `3 files`. */
export function count(value: number, one: string, many = `${one}s`): string {
  return `${value} ${value === 1 ? one : many}`;
}

/** A full SHA as people write it. */
export const shortSha = (sha: string): string => sha.slice(0, 7);

/** A path as its folder and its name. */
export function splitPath(path: string): { folder: string; name: string } {
  const cut = path.lastIndexOf("/") + 1;
  return { folder: path.slice(0, cut), name: path.slice(cut) };
}
