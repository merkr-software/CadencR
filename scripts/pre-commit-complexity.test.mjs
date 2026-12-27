import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { checkEnv, withHookGitEnv } from "./git-hook-env.mjs";
import { buildPrecommitPlan } from "./pre-commit-plan.mjs";
import { formatCommand, runPlan } from "./pre-commit-run.mjs";
import { git as gitIn, initRepo } from "./test-scratch-repo.mjs";
import { testTempDir } from "./test-temp-dir.mjs";
import { planForCommit } from "./verify-commits.mjs";

const plan = (paths, options) =>
  buildPrecommitPlan(
    paths.map((path) => (typeof path === "string" ? { path } : path)),
    options,
  );
const commands = (result) => result.steps.map(({ command }) => formatCommand(command));

const AGENTS = "node scripts/build-agents-md.mjs --check";
const COMPLEXITY = "node scripts/check-complexity.mjs --staged --base HEAD --quiet";
const COMPLEXITY_WITH_TESTS =
  "node scripts/check-complexity.mjs --staged --base HEAD --quiet --with-tests";
const ROOT_TESTS = [
  "pnpm run test:scripts:repository",
  "pnpm run test:scripts:publishing",
  "pnpm run test:scripts:registry",
];

test("complexity check scopes to measured production sources and analyzer changes only", () => {
  for (const path of [
    "packages/desktop/src/stores/ws-session-persisted-actions.ts",
    "packages/desktop/src/components/App.tsx",
    "packages/desktop/electron/main/index.ts",
    "packages/service/src/main.rs",
    "plugins/providers/antigravity/src/lib.rs",
  ]) {
    const result = plan([path]);
    const step = result.steps.find((item) => formatCommand(item.command) === COMPLEXITY);
    assert.ok(step, `${path} must run complexity check`);
    assert.equal(step.preserveGitIndex, true, `${path} complexity step must keep GIT_INDEX_FILE`);
  }

  for (const path of [
    "README.md",
    "scripts/complexity/README.md",
    "plugins/themes/fjord/theme.json",
    "packages/desktop/src/lib/foo.test.ts",
    "packages/desktop/src/routeTree.gen.ts",
    "packages/desktop/src/api/generated/index.ts",
    "packages/desktop/src/env.d.ts",
    "packages/service/src/tests/a.rs",
    "packages/service/src/foo_tests.rs",
    "packages/service/migrations/0100_x.sql",
    "Cargo.lock",
    "scripts/doctor.mjs",
  ]) {
    const cmds = commands(plan([path]));
    assert.ok(
      !cmds.includes(COMPLEXITY) && !cmds.includes(COMPLEXITY_WITH_TESTS),
      `${path} must not trigger complexity check`,
    );
  }

  assert.equal(plan(["scripts/complexity/README.md"]).mode, "docs");

  for (const path of [
    "scripts/complexity/baseline.json",
    "scripts/complexity/cycle_edges.txt",
    "scripts/complexity/source.py",
    "scripts/complexity/requirements.txt",
    "scripts/check-complexity.mjs",
    "scripts/complexity-venv.mjs",
    "scripts/complexity-python.mjs",
    "scripts/complexity-lock.mjs",
  ]) {
    assert.deepEqual(commands(plan([path])), [AGENTS, COMPLEXITY_WITH_TESTS, ...ROOT_TESTS], path);
  }

  const combined = commands(
    plan(["scripts/complexity/baseline.json", "packages/desktop/src/lib/foo.ts"]),
  );
  assert.equal(
    combined.filter((cmd) => cmd.includes("check-complexity.mjs")).length,
    1,
    "mixed baseline + source edits run complexity once with analyzer tests",
  );
  assert.ok(combined.includes(COMPLEXITY_WITH_TESTS));

  // Custom complexityBase (used by verify-commits) and null (root commit).
  const parentBase = commands(
    plan(["packages/service/src/main.rs"], { complexityBase: "abc1234" }),
  );
  assert.ok(
    parentBase.includes("node scripts/check-complexity.mjs --staged --base abc1234 --quiet"),
  );
  const rootCommit = commands(plan(["packages/service/src/main.rs"], { complexityBase: null }));
  assert.ok(rootCommit.includes("node scripts/check-complexity.mjs --staged --quiet"));
});

test("runPlan passes hook git index vars only to steps that request preserveGitIndex", async (t) => {
  const hookEnv = {
    PATH: process.env.PATH,
    GIT_INDEX_FILE: "/tmp/fake.index.lock",
    GIT_DIR: "/tmp/fake.git",
    GIT_PREFIX: "packages/desktop/",
  };
  assert.deepEqual(withHookGitEnv({ PATH: "/bin" }, hookEnv), {
    PATH: "/bin",
    GIT_INDEX_FILE: "/tmp/fake.index.lock",
    GIT_DIR: "/tmp/fake.git",
  });

  const dir = testTempDir(t, "cadencr-precommit-gitenv-");
  const outNormal = join(dir, "normal.json");
  const outStaged = join(dir, "staged.json");
  const dumpEnv = (target) => [
    process.execPath,
    "-e",
    `require("fs").writeFileSync(${JSON.stringify(target)}, JSON.stringify({ index: process.env.GIT_INDEX_FILE ?? null, dir: process.env.GIT_DIR ?? null, prefix: process.env.GIT_PREFIX ?? null }))`,
  ];
  const status = await runPlan(
    {
      steps: [
        { label: "normal", command: dumpEnv(outNormal) },
        { label: "staged", command: dumpEnv(outStaged), preserveGitIndex: true },
      ],
    },
    { env: checkEnv(hookEnv), hookEnv, log: () => {} },
  );
  assert.equal(status, 0);
  assert.deepEqual(JSON.parse(readFileSync(outNormal, "utf8")), {
    index: null,
    dir: null,
    prefix: null,
  });
  assert.deepEqual(JSON.parse(readFileSync(outStaged, "utf8")), {
    index: "/tmp/fake.index.lock",
    dir: "/tmp/fake.git",
    prefix: null,
  });
});

test("verify-commits planForCommit passes parent SHA as complexity base and skips pre-rollout commits", (t) => {
  const repo = testTempDir(t, "cadencr-verify-complexity-");
  const git = (...args) => gitIn(repo, ...args);
  initRepo(repo);

  mkdirSync(join(repo, "packages/desktop/src"), { recursive: true });
  writeFileSync(join(repo, "packages/desktop/src/a.ts"), "export const a = 1;\n");
  git("add", ".");
  git("commit", "-qm", "feat: before complexity wrapper");
  const c1 = git("rev-parse", "HEAD");

  // Commit predating scripts/check-complexity.mjs skips complexity with a visible note.
  const notes = [];
  const p1 = planForCommit(c1, repo, { log: (m) => notes.push(m) });
  assert.ok(!commands(p1).some((c) => c.includes("check-complexity.mjs")));
  assert.match(notes.join("\n"), /predates scripts\/check-complexity\.mjs/);
  // It also predates the groups of root script tests: all of them run, once.
  assert.deepEqual(
    commands(p1).filter((command) => command.includes("test:scripts")),
    ["pnpm run test:scripts"],
  );

  // Once scripts/check-complexity.mjs exists, commit C2 compares against its parent C1 (not HEAD).
  mkdirSync(join(repo, "scripts"), { recursive: true });
  writeFileSync(join(repo, "scripts/check-complexity.mjs"), "// wrapper\n");
  const scripts = Object.fromEntries(ROOT_TESTS.map((command) => [command.split(" ").at(-1), ""]));
  writeFileSync(join(repo, "package.json"), JSON.stringify({ scripts }));
  writeFileSync(join(repo, "packages/desktop/src/a.ts"), "export const a = 2;\n");
  git("add", ".");
  git("commit", "-qm", "feat: add complexity wrapper");
  const c2 = git("rev-parse", "HEAD");
  const p2 = planForCommit(c2, repo, { log: () => {} });
  for (const command of ROOT_TESTS) assert.ok(commands(p2).includes(command), command);
  assert.ok(
    commands(p2).includes(
      `node scripts/check-complexity.mjs --staged --base ${c1} --quiet --with-tests`,
    ),
  );
});
