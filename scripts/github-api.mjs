// Reads of the GitHub API for the scripts that follow workflow runs.
import { execFile } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

/** `gh` reads `{owner}/{repo}` from its folder: this repository, wherever the caller is. */
const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const READ_ATTEMPTS = 5;
const RETRY_MS = 10_000;

const execute = promisify(execFile);
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function gh(...args) {
  const { stdout } = await execute("gh", ["api", ...args], {
    cwd: repoRoot,
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout;
}

/** A read of the API, tried again: one lost request must not end an hour of waiting. */
export async function read(path) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return JSON.parse(await gh(path));
    } catch (error) {
      if (attempt === READ_ATTEMPTS) throw error;
      console.error(`Reading ${path} failed, trying again: ${error.message.trim()}`);
      await sleep(RETRY_MS);
    }
  }
}
