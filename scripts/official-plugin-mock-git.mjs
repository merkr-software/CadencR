import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Track exactly `files` (path -> text or `{ base64 }`) for the `git` double of
 * `root`. Objects of an earlier call are dropped, so they become unknown.
 *
 * Index lines are `mode/id/size/path`, with no mode when `modes` has none: unlike
 * a blank, `/` lets the shell's `read` keep every space of the path, and no
 * tracked file name ends with it. `<id>.batch` is the whole `--batch` answer.
 */
export function trackFiles(root, files, modes) {
  const objects = join(root, "git-objects");
  rmSync(objects, { recursive: true, force: true });
  mkdirSync(objects);
  let index = "";
  for (const path of Object.keys(files).sort()) {
    if (path.includes("\n")) throw new Error("the fixture index holds one path per line");
    const { base64 } = files[path];
    const bytes = base64 === undefined ? Buffer.from(files[path]) : Buffer.from(base64, "base64");
    const id = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    writeFileSync(join(objects, id), bytes);
    const header = Buffer.from(`${id} blob ${bytes.length}\n`);
    writeFileSync(join(objects, `${id}.batch`), Buffer.concat([header, bytes, Buffer.from("\n")]));
    index += `${modes[path] ?? ""}/${id}/${bytes.length}/${path}\n`;
  }
  writeFileSync(join(root, "git-index"), index);
}

/** The arguments of every command the double of `root` received, in order. */
export function gitCalls(root) {
  const words = readFileSync(join(root, "git-calls"), "utf8").split("\0");
  const calls = [];
  for (let at = 0; at < words.length - 1; at += Number(words[at]) + 1)
    calls.push(words.slice(at + 1, at + 1 + Number(words[at])));
  return calls;
}

/**
 * The `git` double, whose refs all resolve to `commit`: only the read-only
 * commands the trusted scripts send, and a failure for anything else, an unknown
 * file or an unknown object. The preparer starts it 11 to 17 times per run, and
 * starting Python that often is about half of a run's CPU: keep it a shell script.
 */
export function writeMockGit(root, commit) {
  writeFileSync(
    join(root, "mock/git"),
    `#!/bin/sh
set -eu
root='${root.replaceAll("'", "'\\''")}'
shift 2
printf '%s\\000' "$#" "$@" >>"$root/git-calls"
for last in "$@"; do :; done
find_path() {
  while IFS=/ read -r mode id size path; do
    if [ "$path" = "$1" ]; then return; fi
  done <"$root/git-index"
  exit 1
}
case "$1 $2" in
'remote get-url') printf '%s\\n' "\${MOCK_ORIGIN-https://github.com/merkr-software/CadencR.git}" ;;
'rev-parse --verify')
  case $last in
  refs/tags/*) printf '%s\\n' "\${MOCK_TAG_COMMIT-${commit}}" ;;
  *) printf '%s\\n' "\${MOCK_COMMIT-${commit}}" ;;
  esac ;;
'ls-tree -r')
  while IFS=/ read -r mode id size path; do
    case $path in "$last"*) ;; *) continue ;; esac
    printf '%s blob %s\\t%s\\000' "\${mode:-100644}" "$id" "$path"
  done <"$root/git-index" ;;
'ls-tree '*)
  find_path "$last"
  printf '%s blob %s\\t%s\\n' "\${mode:-\${MOCK_MODE-100644}}" "$id" "$path" ;;
'cat-file --batch')
  while IFS= read -r id; do
    case $id in *[!0123456789abcdef]*) exit 1 ;; esac
    if [ ! -e "$root/git-objects/$id.batch" ]; then exit 1; fi
    if [ -e "$root/batch-size" ]; then
      printf '%s blob %s\\n' "$id" "$(cat "$root/batch-size")"
      exit 0
    fi
    cat "$root/git-objects/$id.batch"
  done ;;
'cat-file -s')
  find_path "\${last#*:}"
  printf '%s\\n' "$size" ;;
'show '*)
  find_path "\${last#*:}"
  exec cat "$root/git-objects/$id" ;;
*) exit 1 ;;
esac
`,
    { mode: 0o700 },
  );
}
