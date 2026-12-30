import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { CHECK_INPUTS } from "./pre-commit-inputs.mjs";
import { rustJobKey } from "./rust-job-key.mjs";

const require = createRequire(new URL("../package.json", import.meta.url));
const { parse } = require("yaml");
const workflowsDir = new URL("../.github/workflows/", import.meta.url);
const read = (name) => parse(readFileSync(new URL(name, workflowsDir), "utf8"));
const ci = read("ci.yml");

test("the required 'Pre-commit checks' context aggregates every CI job", () => {
  const [id, aggregator] =
    Object.entries(ci.jobs).find(([, job]) => job.name === "Pre-commit checks") ?? [];
  assert.ok(aggregator, "branch protection on main requires a job named 'Pre-commit checks'");
  assert.equal(aggregator.if, "always()", "a failed dependency must still report a result");
  const others = Object.keys(ci.jobs).filter((name) => name !== id);
  assert.deepEqual([...aggregator.needs].sort(), others.sort());
  const gate = aggregator.steps.map((step) => step.run ?? "").join("\n");
  assert.match(gate, /all\(\.value\.result == "success"\)/);
});

test("PR runs cancel superseded runs; branch pushes never do", () => {
  assert.match(ci.concurrency.group, /pull_request/);
  assert.match(ci.concurrency.group, /github\.sha/);
  assert.equal(ci.concurrency["cancel-in-progress"], "${{ github.event_name == 'pull_request' }}");
});

test("Node setup follows the repo pin and preserves the LSP runtime qualification baseline", () => {
  for (const name of readdirSync(workflowsDir).filter((file) => file.endsWith(".yml"))) {
    for (const [jobId, job] of Object.entries(read(name).jobs)) {
      const steps = (job.steps ?? []).filter((step) =>
        step.uses?.startsWith("actions/setup-node@"),
      );
      const qualifiesLspRuntime = name === "lsp-catalog-qualification.yml" && jobId === "runtime";
      if (qualifiesLspRuntime) assert.equal(steps.length, 1, "setup Node for LSP qualification");
      const expected = qualifiesLspRuntime
        ? { "node-version": "22.19.0" }
        : { "node-version-file": ".nvmrc" };
      for (const step of steps) {
        for (const key of ["node-version", "node-version-file"]) {
          assert.equal(step.with?.[key], expected[key], `${name}#${jobId} ${key}`);
        }
      }
    }
  }
});

test("third-party actions are pinned to a full commit SHA", () => {
  for (const name of readdirSync(workflowsDir).filter((file) => file.endsWith(".yml"))) {
    for (const [jobId, job] of Object.entries(read(name).jobs)) {
      for (const step of job.steps ?? []) {
        if (!step.uses || step.uses.startsWith("./")) continue;
        assert.match(step.uses, /@[0-9a-f]{40}$/, `${name}#${jobId} uses ${step.uses}`);
      }
    }
  }
});

test("the Rust job runs fmt, clippy and streamed tests under a step timeout", () => {
  const steps = ci.jobs.rust.steps;
  const runs = steps.map((step) => step.run ?? "").join("\n");
  assert.match(runs, /rustup toolchain install\n/, "toolchain must come from rust-toolchain.toml");
  for (const script of ["format:check", "lint", "test -- --nocapture"]) {
    assert.ok(runs.includes(`pnpm --filter @cadencr/service run ${script}`), script);
  }
  assert.ok(runs.includes("node scripts/check-cargo-features.mjs"));
  const tests = steps.find((step) => step.run?.includes("run test"));
  assert.ok(tests["timeout-minutes"] > 0);
  assert.ok(steps.some((step) => step.uses?.startsWith("Swatinem/rust-cache@")));
  const { scripts } = JSON.parse(
    readFileSync(new URL("../packages/service/package.json", import.meta.url), "utf8"),
  );
  assert.match(scripts["format:check"], /cargo fmt --all\b/);
  assert.match(scripts.lint, /cargo clippy --workspace --all-targets\b/);
  assert.equal(scripts.test, "node ../../scripts/rust-tests.mjs");
});

test("the Rust job skips its checks only when all of them passed on the same inputs", () => {
  const { steps, if: condition } = ci.jobs.rust;
  assert.equal(condition, undefined, "path-skipping a job would fail the required aggregate");
  const lookup = steps.findIndex((step) => step.id === "passed");
  assert.equal(steps[lookup].with["lookup-only"], true);
  assert.equal(steps[lookup].with["restore-keys"], undefined, "only the exact inputs count");
  for (const step of steps.slice(0, lookup)) assert.equal(step.if, undefined);
  for (const step of steps.slice(lookup + 1)) {
    // No status function: GitHub then also requires every earlier step to have succeeded.
    assert.equal(step.if, "steps.passed.outputs.cache-hit != 'true'", step.name ?? step.uses);
    assert.equal(step["continue-on-error"], undefined, step.name ?? step.uses);
  }
  const save = steps.at(-1);
  assert.match(save.uses, /^actions\/cache\/save@/);
  for (const input of ["path", "key"]) assert.equal(save.with[input], steps[lookup].with[input]);
});

test("the Rust job's key covers the files its steps name, and the runner image", () => {
  const { rustJob: reads } = CHECK_INPUTS;
  const runs = ci.jobs.rust.steps.map((step) => `${step.run ?? ""}\n${step.env?.MANIFEST ?? ""}`);
  const named = [...runs.join("\n").matchAll(/\b(?:scripts|examples)\/[\w./-]+/g)].map(
    ([path]) => path,
  );
  assert.ok(named.length > 5);
  for (const path of [
    ...named,
    ".github/workflows/ci.yml",
    "packages/service/src/host.rs",
    "packages/tab-kit/src/index.ts",
    "packages/desktop/src/components/ui/button.tsx",
    "plugins/release-policy.json",
    "docs/TELEMETRY.md",
    "pnpm-lock.yaml",
    "packages/desktop/package.json",
    "packages/landing/package.json",
  ])
    assert.ok(reads(path), path);
  for (const path of ["packages/desktop/src/App.tsx", "docs/ARCHITECTURE.md", "README.md"])
    assert.ok(!reads(path), path);

  const files = new Map([
    ["Cargo.lock", "100644 a"],
    ["README.md", "100644 b"],
  ]);
  const image = { ImageOS: "ubuntu24", ImageVersion: "20261215.1" };
  const key = rustJobKey(files, image);
  assert.equal(rustJobKey(new Map(files).set("README.md", "100644 c"), image), key);
  assert.notEqual(rustJobKey(new Map(files).set("Cargo.lock", "100644 c"), image), key);
  assert.notEqual(rustJobKey(files, { ...image, ImageVersion: "20261222.1" }), key);
});

test("the Web job excludes packages whose checks belong to the Rust workspace", () => {
  const run = ci.jobs.web.steps.find((step) => step.run?.includes("pnpm turbo run"))?.run;
  assert.ok(run, "Web must run its Turbo checks");
  const packagesDir = new URL("../packages/", import.meta.url);
  const webScripts = new Set(["format:check", "lint", "ts-check", "knip"]);
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifest = new URL(`${entry.name}/package.json`, packagesDir);
    if (!existsSync(manifest)) continue;
    const { name, scripts = {} } = JSON.parse(readFileSync(manifest, "utf8"));
    const runsRust = Object.entries(scripts).some(
      ([script, command]) =>
        webScripts.has(script) && /scripts\/cargo-env\.mjs\s+cargo\b/.test(command),
    );
    if (runsRust) {
      assert.ok(run.includes(`--filter='!${name}'`), `${name} must stay in the Rust job`);
    }
  }
});

test("the scripts job checks complexity against the PR base and retains failed reports", () => {
  const { steps } = ci.jobs.scripts;
  const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"));
  assert.ok(checkout.with["fetch-depth"] >= 200);
  const check = steps.find((step) => step.run?.includes("python scripts/complexity --check"));
  assert.match(check.env.BASE_SHA, /github\.event\.pull_request\.base\.sha/);
  assert.match(check.run, /--base "\$BASE_SHA"/);
  assert.match(check.run, /--require-hashes/);
  assert.match(check.run, /unittest discover -s scripts\/complexity/);
  const report = steps.find((step) => step.with?.name === "complexity");
  assert.equal(report.if, "!cancelled()");
  assert.match(report.with.path, /complexity\.json$/);
});

test("only branch pushes save the Turbo cache", () => {
  for (const jobId of ["web", "vitest"]) {
    const steps = ci.jobs[jobId].steps;
    assert.ok(
      steps.some((step) => step.uses?.startsWith("actions/cache/restore@")),
      jobId,
    );
    assert.ok(!steps.some((step) => /^actions\/cache@/.test(step.uses ?? "")), jobId);
    const save = steps.find((step) => step.uses?.startsWith("actions/cache/save@"));
    assert.equal(save?.if, "github.event_name != 'pull_request'", jobId);
  }
});

test("CodeQL analyzes PRs into main and the version integration branches", () => {
  const codeql = read("codeql.yml");
  assert.deepEqual(codeql.on.pull_request.branches, ["main", "release/[0-9]*", "v*"]);
  assert.deepEqual(codeql.on.push.branches, ["main"]);
  assert.ok(codeql.on.schedule.length > 0);
});

test("official plugins have a separate read-only job included in the required gate", () => {
  const job = ci.jobs.plugins;
  assert.ok(job);
  assert.equal(job.if, undefined, "path-skipping a job would fail the required aggregate");
  assert.equal(ci.permissions.contents, "read");
  assert.equal(job.permissions, undefined);
  assert.ok(ci.jobs["precommit-checks"].needs.includes("plugins"));
  const runs = job.steps.map((step) => step.run ?? "").join("\n");
  for (const command of [
    "pnpm install --frozen-lockfile",
    "pnpm run test:plugins",
    "fetch-released-cli.sh",
    "scripts/cli-qualification.env",
    "plugin validate",
    "registry pack-theme",
    "cmp",
    "tar -tzf",
    "node scripts/rehearse-plugin-releases.mjs",
  ])
    assert.ok(runs.includes(command), command);
  assert.doesNotMatch(
    runs,
    /live-qa|resume-qa|\bsmoke\b|git push|gh release|sign-index|publish-registry/,
  );
  assert.doesNotMatch(
    JSON.stringify(job),
    /secrets\.|contents:write|upload-artifact|CADENCR_MANAGED_/,
  );
});

test("Electron exercises both PR platforms and checks the macOS-only process test ran", () => {
  const job = ci.jobs.electron;
  assert.deepEqual(job.strategy.matrix.os, ["ubuntu-latest", "macos-15"]);
  assert.equal(job["runs-on"], "${{ matrix.os }}");
  assert.equal(job.strategy["fail-fast"], false);
  assert.equal(job.if, undefined);
  const mac = job.steps.find((step) => step.if === "runner.os == 'macOS'");
  assert.match(mac.run, /-p cadencr-process --lib process_table::tests/);
  assert.match(
    mac.run,
    /grep -F 'a_failed_group_listing_is_an_error_not_an_empty_group \.\.\. ok'/,
  );
  const run = job.steps.find((step) => step.run?.includes("pnpm qa:electron"));
  assert.match(run.run, /xvfb-run .*dbus-run-session -- pnpm qa:electron/);
  assert.match(run.run, /else\s+pnpm qa:electron/);
  assert.ok(run["timeout-minutes"] > 0);
  assert.ok(!job["continue-on-error"] && !run["continue-on-error"]);
  const upload = job.steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"));
  assert.equal(upload.if, "failure()");
  assert.doesNotMatch(upload.with.path, /state\.json|\.db|\.env|\.log|\*\*/);
});

test("a push to an integration branch runs the CI, one to a plugin release branch does not", () => {
  // GitHub's filter patterns, for the characters these ones use.
  const matches = (pattern, branch) =>
    new RegExp(`^${pattern.replaceAll(".", "\\.").replaceAll("*", "[^/]*")}$`).test(branch);
  const runs = (branch) => ci.on.push.branches.some((pattern) => matches(pattern, branch));
  for (const branch of ["main", "release/0.19", "release/1.0", "v0.19.0"]) {
    assert.ok(runs(branch), branch);
  }
  for (const branch of ["release/cursor-0.1.7", "release/antigravity-0.1.6", "feat/x"]) {
    assert.ok(!runs(branch), branch);
  }
});

test("the secret scan reads every commit since the last release with a pinned TruffleHog", () => {
  const { steps } = ci.jobs.secrets;
  const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"));
  assert.equal(checkout.with["fetch-depth"], 0, "the range starts at a tag");
  assert.equal(checkout.with["persist-credentials"], false);
  const install = steps.find((step) => step.name === "Install TruffleHog");
  assert.match(install.env.SHA256, /^[0-9a-f]{64}$/);
  assert.match(install.run, /sha256sum --check --strict/);
  assert.ok(install.run.indexOf("sha256sum") < install.run.indexOf("tar -xzf"));
  assert.equal(steps.at(-1).run, "node scripts/scan-secrets.mjs");
  assert.ok(steps.every((step) => !step["continue-on-error"] && !step.if));
});
