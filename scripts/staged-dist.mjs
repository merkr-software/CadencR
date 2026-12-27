// Builds a package's dist/ aside, then swaps it in. The first Rust build of a checkout
// rebuilds the tab packages while Turbo may be running their tests, or those of a package
// that reads them: dist/ is away for two renames, not for the whole build.
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

/** `next` is the folder to build into; `publish()` makes it `dist`. */
export function stagedDist(dist) {
  // Both folders are named dist so that Git ignores them.
  const staging = join(dirname(dist), `.build-${process.pid}`);
  const next = join(staging, "next", "dist");
  const previous = join(staging, "previous", "dist");
  const remove = (path) => rmSync(path, { recursive: true, force: true });
  process.once("exit", () => remove(staging));
  remove(staging);
  mkdirSync(next, { recursive: true });
  mkdirSync(dirname(previous), { recursive: true });

  const tryRename = (from, to, ...expected) => {
    try {
      renameSync(from, to);
      return true;
    } catch (error) {
      if (!expected.includes(error?.code)) throw error;
      return false;
    }
  };
  const publish = () => {
    do {
      remove(previous);
      tryRename(dist, previous, "ENOENT");
      // Another build may publish between the two renames: replace its folder too.
    } while (!tryRename(next, dist, "ENOTEMPTY", "EEXIST"));
  };
  return { next, publish };
}
