// Remembers which checks passed on which files, so a commit does not repeat a
// check whose inputs have not changed since: a change split into several
// commits, a commit retried after a later step failed.
//
// Every checkout of the repository shares the record, kept in Git's common
// directory. It holds only passes, on the files as they were before and after
// the check: one edited while the check ran is checked again.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { DESKTOP_ENV, SERVICE_ENV } from "./dev-env.mjs";
import { checkEnv } from "./git-hook-env.mjs";
import { CHECK_INPUTS } from "./pre-commit-inputs.mjs";

const DIRECTORY = "cadencr-checks";
// Checks also depend on what no file says, such as the tools on the machine.
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
// Git ignores these, and tests read them.
const IGNORED_INPUTS = [SERVICE_ENV, DESKTOP_ENV];
// A link in the checkouts of scripts/verify-commits.mjs, which `target/` in
// .gitignore does not match. Cargo writes there; no check reads it as a source.
const BUILD_OUTPUT = "target";

function git(cwd, args) {
  const result = spawnSync("git", args, {
    cwd,
    // The checks read the working tree, not the index of the commit in progress.
    env: checkEnv(process.env),
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || `git ${args.join(" ")} failed`);
  return result.stdout;
}

const paths = (output) => output.split("\0").filter(Boolean);

/** The blob id Git gives this content, so a file hashes the same before and after `git add`. */
function blobId(content) {
  return createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}

/** `path`'s mode and blob id as `git add` would record them; null when it is gone. */
function fileId(path) {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) return `120000 ${blobId(Buffer.from(readlinkSync(path)))}`;
    if (stat.isDirectory()) return "160000 directory";
    return `${stat.mode & 0o100 ? "100755" : "100644"} ${blobId(readFileSync(path))}`;
  } catch (error) {
    // Deleted, maybe since Git listed it: an editor's temporary file.
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

/** Every file of the checkout, `path -> mode and content id`, as it is on disk. */
export function snapshot(root) {
  const files = new Map();
  for (const entry of paths(git(root, ["ls-files", "--stage", "-z"]))) {
    const [meta, path] = entry.split("\t");
    files.set(path, meta.split(" ").slice(0, 2).join(" "));
  }
  // Index entries are only right for files the working tree has not changed.
  const changed = [
    ...paths(git(root, ["diff-files", "--name-only", "-z"])),
    ...paths(git(root, ["ls-files", "--others", "--exclude-standard", "-z"])),
    ...IGNORED_INPUTS,
  ];
  for (const path of changed) {
    if (path === BUILD_OUTPUT) continue;
    const id = fileId(join(root, path));
    if (id === null) files.delete(path);
    else files.set(path, id);
  }
  return files;
}

/** One id for all the files the `inputs` rule (pre-commit-inputs.mjs) reads. */
export function inputsId(files, inputs) {
  const reads = CHECK_INPUTS[inputs];
  const hash = createHash("sha256");
  for (const path of [...files.keys()].toSorted()) {
    if (reads(path)) hash.update(`${path}\0${files.get(path)}\n`);
  }
  return hash.digest("hex");
}

/** The key a pass of `command` on these inputs is recorded under. */
export function checkKey(id, command) {
  const context = [process.platform, process.arch, process.version, id, command];
  return createHash("sha256").update(JSON.stringify(context)).digest("hex");
}

/** The record of `root`'s repository. `fresh` ignores past passes, and still adds new ones. */
export function openPassedChecks(root, { fresh = false, now = Date.now } = {}) {
  const common = resolve(root, git(root, ["rev-parse", "--git-common-dir"]).trim());
  const directory = join(common, DIRECTORY);
  const isCurrent = (name) => {
    const stat = statSync(join(directory, name), { throwIfNoEntry: false });
    return stat !== undefined && now() - stat.mtimeMs < MAX_AGE_MS;
  };
  let pruned = false;
  return {
    has: (key) => !fresh && isCurrent(key),
    add(key, label) {
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, key), `${label}\n`);
      if (pruned) return;
      pruned = true;
      for (const name of readdirSync(directory)) {
        // `force`: another commit may be pruning the same file.
        if (!isCurrent(name)) rmSync(join(directory, name), { force: true });
      }
    },
  };
}
