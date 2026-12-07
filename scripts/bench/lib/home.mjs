// A fresh, disposable HOME per measured app: its own ~/.cadencr, a clean
// ~/.claude (no user plugins, skills, MCP servers or CLAUDE.md, like ADEMark's
// clean snapshot), the user's own `claude` binary on PATH, and the arena repo.
// The real ~/.claude is never read or written.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

/** Fixed identity and date, so the arena commit has the same hash everywhere (ADEMark arena.ts). */
const ARENA_GIT_ENV = {
  GIT_AUTHOR_NAME: "ademark",
  GIT_AUTHOR_EMAIL: "ademark@localhost",
  GIT_AUTHOR_DATE: "2026-10-19T00:00:00Z",
  GIT_COMMITTER_NAME: "ademark",
  GIT_COMMITTER_EMAIL: "ademark@localhost",
  GIT_COMMITTER_DATE: "2026-10-19T00:00:00Z",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
const ARENA_GIT_ARGS = ["-c", "commit.gpgsign=false", "-c", "core.autocrlf=false"];

/** The user's installed `claude`, resolved to its versioned binary. */
export function resolveClaudeBinary(env = process.env) {
  const found = spawnSync("/bin/sh", ["-c", "command -v claude"], { env, encoding: "utf8" });
  const onPath = found.stdout.trim() || path.join(os.homedir(), ".local", "bin", "claude");
  const binary = realpathSync(onPath);
  const version = spawnSync(binary, ["--version"], { encoding: "utf8", env: { PATH: env.PATH } });
  return { binary, version: version.stdout.trim().split(" ")[0] || "unknown" };
}

function gitArena(cwd, ...args) {
  const result = spawnSync("git", [...ARENA_GIT_ARGS, ...args], {
    cwd,
    env: { ...process.env, ...ARENA_GIT_ENV },
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

/** A fresh git repo of ADEMark's arena at `dest`, one commit on `main`. Returns its commit. */
export function prepareArena(ademarkDir, dest) {
  rmSync(dest, { recursive: true, force: true });
  cpSync(path.join(ademarkDir, "arena"), dest, { recursive: true });
  gitArena(dest, "init", "-q", "-b", "main");
  gitArena(dest, "add", "-A");
  gitArena(dest, "commit", "-q", "-m", "arena");
  return gitArena(dest, "rev-parse", "HEAD");
}

function writeClaudeConfig(home, arenaDirs) {
  mkdirSync(path.join(home, ".claude"), { recursive: true });
  const projects = Object.fromEntries(
    arenaDirs.map((dir) => [
      dir,
      { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true },
    ]),
  );
  // What `claude` writes after a first login and a folder trust: nothing else.
  writeFileSync(
    path.join(home, ".claude.json"),
    `${JSON.stringify({ hasCompletedOnboarding: true, autoUpdates: false, projects }, null, 2)}\n`,
  );
}

/**
 * Creates `<root>/homes/<name>`: returns `{ home, arena, claude }`. A home that
 * exists is replaced: homes are disposable bench state.
 */
export function createHome({ root, name, ademarkDir }) {
  const home = path.join(root, "homes", name);
  rmSync(home, { recursive: true, force: true });
  mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
  const claude = resolveClaudeBinary();
  symlinkSync(claude.binary, path.join(home, ".local", "bin", "claude"));
  // Login shells (the service reads its PATH from one) find `claude` like after the installer.
  writeFileSync(path.join(home, ".zprofile"), 'export PATH="$HOME/.local/bin:$PATH"\n');
  writeFileSync(
    path.join(home, ".gitconfig"),
    "[user]\n\tname = bench\n\temail = bench@localhost\n[init]\n\tdefaultBranch = main\n",
  );
  const arena = path.join(home, "arena");
  const arenaCommit = prepareArena(ademarkDir, arena);
  writeClaudeConfig(home, [arena, realpathSync(arena)]);
  return {
    home,
    arena,
    arenaCommit,
    claude,
    linkTarget: readlinkSync(path.join(home, ".local", "bin", "claude")),
  };
}

/**
 * The environment every measured process gets: the fake HOME, no inherited
 * agent-session variables, no Claude auto-update, and the account's access
 * token in memory only (never written to disk or logs).
 */
export function benchEnv({ home, extra = {} }) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(CLAUDE|CLAUDECODE|ANTHROPIC|CADENCR|VITE_|ELECTRON|NODE_OPTIONS|OTEL_)/.test(key))
      continue;
    env[key] = value;
  }
  return {
    ...env,
    HOME: home,
    PATH: `${path.join(home, ".local", "bin")}:/usr/bin:/bin:/usr/sbin:/sbin`,
    DISABLE_AUTOUPDATER: "1",
    ...extra,
  };
}

/** The current Claude access token of the signed-in account, read from the login keychain. */
export function readClaudeToken() {
  const result = spawnSync(
    "security",
    ["find-generic-password", "-s", "Claude Code-credentials", "-a", os.userInfo().username, "-w"],
    { encoding: "utf8" },
  );
  if (result.status !== 0) throw new Error("no Claude Code credentials in the login keychain");
  const oauth = JSON.parse(result.stdout).claudeAiOauth;
  if (!oauth?.accessToken) throw new Error("the Claude Code credential has no access token");
  if (oauth.expiresAt < Date.now() + 30 * 60_000) {
    throw new Error(
      "the Claude access token expires within 30 min: run `claude` once to refresh it",
    );
  }
  return oauth.accessToken;
}
