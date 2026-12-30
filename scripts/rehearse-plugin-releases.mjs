#!/usr/bin/env node
// Prepares every official theme and page the way its release tag would, from the
// committed tree and with the released CLI, and throws the result away.
//
//   node scripts/rehearse-plugin-releases.mjs [plugin ...]     # Linux x86_64
//
// `official-plugin-release.yml` starts on a tag, which spends the version: a
// problem in the policy, a digest or a CLI pin used to be found there. The tags
// exist only in a scratch repository; nothing is pushed, signed or published.
//
// Language servers and native providers are absent: their archives come from
// their own qualification workflows, which run before their tags.
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { checkEnv } from "./git-hook-env.mjs";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const REPOSITORY = "merkr-software/CadencR";
/** Each preparation downloads and checks the released CLI on its own. */
const PARALLEL = 4;

const execute = promisify(execFile);
const cleanEnv = checkEnv(process.env);
const git = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: cleanEnv });

/** The plugins this can prepare, each with the tag that would release it. */
export function rehearsals(policy, wanted = []) {
  const all = Object.entries(policy.plugins)
    .filter(([, { kind }]) => kind === "theme" || kind === "page")
    .map(([id, { kind, version }]) => ({ id, kind, tag: `plugins/${id}/v${version}` }));
  const unknown = wanted.filter((id) => !all.some((plugin) => plugin.id === id));
  if (unknown.length > 0) throw new Error(`not a theme or a page of the policy: ${unknown}`);
  return wanted.length > 0 ? all.filter(({ id }) => wanted.includes(id)) : all;
}

/** A bare repository that borrows the objects of `root` and has the release tags. */
export function scratchRepository(root, directory, commit, tags) {
  git(root, "init", "--quiet", "--bare", directory);
  const objects = resolve(root, git(root, "rev-parse", "--git-path", "objects").trim());
  git(directory, "remote", "add", "origin", `https://github.com/${REPOSITORY}`);
  const env = { ...cleanEnv, GIT_ALTERNATE_OBJECT_DIRECTORIES: objects };
  for (const tag of tags) {
    execFileSync("git", ["-C", directory, "update-ref", `refs/tags/${tag}`, commit], { env });
  }
  return env;
}

async function prepare({ id, kind, tag }, { commit, env, repository, scratch }) {
  // The preparer leaves its diagnostics beside its output: one folder per plugin.
  const folder = join(scratch, id);
  mkdirSync(folder);
  const args = [repository, commit, tag, join(folder, "release")];
  try {
    if (kind === "page") {
      const store = join(folder, "built");
      const build = ["plugins/pages/scripts/build.mjs", "--check", "--tag", tag, "--store", store];
      await execute(process.execPath, build, { cwd: repoRoot });
      args.push(store);
    }
    await execute("sh", ["scripts/official-plugin-release.sh", ...args], {
      cwd: repoRoot,
      env: {
        ...env,
        GITHUB_REPOSITORY: REPOSITORY,
        GITHUB_SHA: commit,
        GITHUB_REF: `refs/tags/${tag}`,
      },
    });
    return null;
  } catch (error) {
    const logs = readdirSync(folder).filter((name) => name.endsWith(".log"));
    return [
      error.stdout,
      error.stderr ?? error.message,
      ...logs.map((name) => readFileSync(join(folder, name), "utf8")),
    ]
      .filter(Boolean)
      .join("\n");
  }
}

async function main(wanted) {
  const commit = git(repoRoot, "rev-parse", "HEAD").trim();
  const plugins = rehearsals(
    JSON.parse(git(repoRoot, "show", `${commit}:plugins/release-policy.json`)),
    wanted,
  );
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "cadencr-plugin-rehearsal-")));
  const failed = [];
  try {
    const repository = join(scratch, "source.git");
    const tags = plugins.map(({ tag }) => tag);
    const env = scratchRepository(repoRoot, repository, commit, tags);
    const queue = [...plugins];
    const work = async () => {
      for (let plugin = queue.shift(); plugin; plugin = queue.shift()) {
        const problem = await prepare(plugin, { commit, env, repository, scratch });
        console.log(`${problem ? "FAILED" : "ready "} ${plugin.tag}`);
        if (problem) failed.push({ plugin, problem });
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, work));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  for (const { plugin, problem } of failed) console.error(`\n${plugin.tag}:\n${problem.trim()}`);
  return failed.length === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
