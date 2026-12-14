import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  UsageError,
  complexityPythonArgs,
  parseComplexityArgs,
  runComplexityCheck,
} from "./check-complexity.mjs";
import { isComplexitySource, isComplexityToolFile } from "./pre-commit.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..");

test("isComplexitySource matches scripts/complexity/source.py production() across languages and exclusions", () => {
  const matrix = [
    ["packages/desktop/src/stores/ws-session-persisted-actions.ts", true],
    ["packages/desktop/src/components/App.tsx", true],
    ["packages/desktop/electron/main/index.ts", true],
    ["packages/service/src/main.rs", true],
    ["packages/registry-core/src/index.rs", true],
    ["plugins/providers/cursor/src/proxy/mod.rs", true],
    ["plugins/providers/antigravity/src/lib.rs", true],
    ["plugins/providers/demo/src/index.tsx", true],
    ["packages/desktop/src/lib/foo.test.ts", false],
    ["packages/desktop/src/lib/foo.spec.tsx", false],
    ["packages/desktop/src/routeTree.gen.ts", false],
    ["packages/desktop/src/env.d.ts", false],
    ["packages/desktop/src/api/generated/index.ts", false],
    ["packages/desktop/src/__tests__/helper.ts", false],
    ["packages/desktop/src/fixtures/sample.ts", false],
    ["packages/desktop/electron/main.test.ts", false],
    ["packages/service/src/tests/a.rs", false],
    ["packages/service/src/test/a.rs", false],
    ["packages/service/src/b_tests.rs", false],
    ["packages/service/src/b_test.rs", false],
    ["packages/service/src/tests_extra.rs", false],
    ["packages/service/src/test_helper.rs", false],
    ["packages/service/vendor/a/src/lib.rs", false],
    ["packages/brand/src/tokens.mjs", false],
    ["plugins/providers/cursor/src/provider.mjs", false],
    ["plugins/themes/fjord/theme.json", false],
    ["README.md", false],
    ["scripts/pre-commit.mjs", false],
  ];

  for (const [file, expected] of matrix) {
    assert.equal(isComplexitySource(file), expected, file);
  }

  // Cross-check the exact `production()` function AST from scripts/complexity/source.py
  // without importing third-party tree-sitter packages.
  const pythonCheck = [
    "import ast, json, re, sys",
    "tree = ast.parse(open(sys.argv[1]).read())",
    "fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'production')",
    "ns = {'re': re}",
    "exec(compile(ast.Module(body=[fn], type_ignores=[]), sys.argv[1], 'exec'), ns)",
    "paths = json.loads(sys.argv[2])",
    "print(json.dumps([bool(ns['production'](p)) for p in paths]))",
  ].join("\n");
  const result = spawnSync(
    "python3",
    [
      "-c",
      pythonCheck,
      join(REPO_ROOT, "scripts/complexity/source.py"),
      JSON.stringify(matrix.map(([file]) => file)),
    ],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    JSON.parse(result.stdout),
    matrix.map(([, expected]) => expected),
    "JS isComplexitySource and Python source.production must agree",
  );
});

test("isComplexityToolFile matches complexity config and analyzer scripts but not docs", () => {
  for (const path of [
    "scripts/complexity/baseline.json",
    "scripts/complexity/cycle_edges.txt",
    "scripts/complexity/source.py",
    "scripts/complexity/metrics.py",
    "scripts/complexity/requirements.txt",
    "scripts/complexity/test_complexity.py",
    "scripts/check-complexity.mjs",
    "scripts/complexity-venv.mjs",
    "scripts/complexity-python.mjs",
    "scripts/complexity-lock.mjs",
  ]) {
    assert.equal(isComplexityToolFile(path), true, path);
  }
  for (const path of [
    "scripts/complexity/README.md",
    "scripts/doctor.mjs",
    "packages/desktop/src/a.ts",
  ]) {
    assert.equal(isComplexityToolFile(path), false, path);
  }
});

test("parseComplexityArgs and complexityPythonArgs handle flags, inline values, help, and relative --json", () => {
  assert.deepEqual(complexityPythonArgs(parseComplexityArgs([])), [
    "scripts/complexity",
    "--check",
  ]);
  assert.deepEqual(
    complexityPythonArgs(
      parseComplexityArgs(["--", "--staged", "--base=HEAD", "--quiet", "--with-tests"]),
    ),
    ["scripts/complexity", "--check", "--staged", "--base", "HEAD", "--quiet"],
  );
  assert.deepEqual(complexityPythonArgs(parseComplexityArgs(["--tighten"])), [
    "scripts/complexity",
    "--tighten",
  ]);
  assert.deepEqual(
    complexityPythonArgs(parseComplexityArgs(["--inventory", "--json=out.json"]), "/caller/sub"),
    ["scripts/complexity", "--json", resolve("/caller/sub", "out.json")],
  );
  assert.equal(parseComplexityArgs(["--help"]).help, true);
  assert.equal(parseComplexityArgs(["-h"]).help, true);

  for (const [argv, pattern] of [
    [["--staged", "--tighten"], /cannot be used with --tighten/],
    [["--base", "HEAD", "--inventory"], /requires check mode/],
    [["--check", "--tighten"], /conflicting mode flags/],
    [["--base"], /requires a value/],
    [["--base="], /requires a value/],
    [["--unknown"], /unknown argument/],
  ]) {
    assert.throws(
      () => parseComplexityArgs(argv),
      (error) => error instanceof UsageError && pattern.test(error.message),
      argv.join(" "),
    );
  }

  const badCli = spawnSync(
    process.execPath,
    [join(REPO_ROOT, "scripts/check-complexity.mjs"), "--unknown"],
    { encoding: "utf8" },
  );
  assert.equal(badCli.status, 2, "CLI usage errors must exit with code 2");

  const helpCli = spawnSync(
    process.execPath,
    [join(REPO_ROOT, "scripts/check-complexity.mjs"), "--help"],
    { encoding: "utf8" },
  );
  assert.equal(helpCli.status, 0);
  assert.match(helpCli.stdout, /usage: node scripts\/check-complexity\.mjs/);
});

test("runComplexityCheck isolates GIT_* for venv/unittest, drops GIT_PREFIX, and short-circuits on test failure", () => {
  const hookEnv = {
    PATH: "/usr/bin",
    GIT_INDEX_FILE: "/repo/.git/next-index-123.lock",
    GIT_DIR: "/repo/.git",
    GIT_PREFIX: "packages/desktop/",
  };

  const calls = [];
  let venvEnv = null;
  const status = runComplexityCheck(
    parseComplexityArgs(["--staged", "--base", "HEAD", "--quiet", "--with-tests"]),
    {
      repoRoot: "/repo",
      env: hookEnv,
      log: () => {},
      ensureVenv: ({ env }) => {
        venvEnv = env;
        return { python: "/venv/bin/python", venvDir: "/venv", created: false };
      },
      exec: (python, args, { cwd, env }) => {
        calls.push({ python, args, cwd, env });
        return 0;
      },
    },
  );

  assert.equal(status, 0);
  assert.equal(venvEnv.GIT_INDEX_FILE, undefined);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].args, ["-m", "unittest", "discover", "-s", "scripts/complexity"]);
  assert.equal(calls[0].env.GIT_INDEX_FILE, undefined);
  assert.equal(calls[1].env.GIT_INDEX_FILE, "/repo/.git/next-index-123.lock");
  assert.equal(calls[1].env.GIT_PREFIX, undefined, "GIT_PREFIX must not be forwarded");

  const aborted = [];
  const failed = runComplexityCheck(parseComplexityArgs(["--with-tests"]), {
    repoRoot: "/repo",
    env: hookEnv,
    log: () => {},
    ensureVenv: () => ({ python: "/venv/bin/python", venvDir: "/venv", created: false }),
    exec: (_python, args) => {
      aborted.push(args);
      return 1;
    },
  });
  assert.equal(failed, 1);
  assert.equal(
    aborted.length,
    1,
    "must stop before running scripts/complexity when unittest fails",
  );
});
