import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { checkEnv } from "./git-hook-env.mjs";
import { SERVICE_CONTRACTS } from "./pre-commit-inputs.mjs";
import { buildPrecommitPlan, classifyPath, parseNameStatus } from "./pre-commit-plan.mjs";
import { formatCommand } from "./pre-commit-run.mjs";
import { prepareChecks, settleDependencies } from "./pre-commit.mjs";
import { parseWorkspaceMembers, SERVICE_LAYERS } from "./cargo-workspace.mjs";
import { providerBoundaryManifest } from "./check-provider-boundaries.mjs";
import { testTempDir } from "./test-temp-dir.mjs";

const plan = (paths, options) =>
  buildPrecommitPlan(
    paths.map((path) => (typeof path === "string" ? { path } : path)),
    options,
  );
const commands = (result) => result.steps.map(({ command }) => formatCommand(command));
const labels = (result) => result.steps.map(({ label }) => label);

const AGENTS = "node scripts/build-agents-md.mjs --check";
const COMPLEXITY = "node scripts/check-complexity.mjs --staged --base HEAD --quiet";
const COMPLEXITY_WITH_TESTS =
  "node scripts/check-complexity.mjs --staged --base HEAD --quiet --with-tests";
const ROOT_TESTS = "pnpm run test:scripts:repository";
// Every plan past the docs-only one ends with them.
const LAST = ["pnpm run test:scripts:publishing", "pnpm run test:scripts:registry"];
const PLUGINS = [
  "pnpm run check:plugin:cursor",
  "pnpm run test:plugin:cursor",
  "pnpm run test:plugin:themes",
];
const RUST_FIRST = [
  "pnpm --filter @cadencr/service run format:check",
  "node scripts/check-cargo-features.mjs",
];
const RUST_LAST = [
  "pnpm --filter @cadencr/service run lint",
  "pnpm --filter @cadencr/service run test",
];
// Scoped Rust plans start with the quick checks, before the root script tests.
const RUST_AROUND_ROOT_TESTS = [...RUST_FIRST, ROOT_TESTS, ...RUST_LAST, ...LAST];
const FULL =
  "pnpm turbo run format:check lint ts-check test knip --filter=!@cadencr/service --filter=!@cadencr/cli --log-order=stream";
// `formatCommand` quotes the `!` a shell would expand.
const quoted = (command) => command.replace(/--filter=!\S+/g, (filter) => `'${filter}'`);

test("an empty or docs-only commit only checks AGENTS.md", () => {
  assert.deepEqual(commands(plan([])), [AGENTS]);
  const docs = plan([
    "README.md",
    "docs/qa/x.png",
    "packages/service/README.md",
    ".claude/rules/a.md",
  ]);
  assert.equal(docs.mode, "docs");
  assert.deepEqual(commands(docs), [AGENTS]);
});

test("markdown inside a package's src/ is content, not docs", () => {
  assert.deepEqual(classifyPath("packages/landing/src/content/docs/intro.mdx"), [
    "other",
    "landing",
  ]);
  assert.deepEqual(classifyPath("packages/landing/README.md"), ["docs"]);
});

test("a desktop source change runs desktop static checks and only related tests", () => {
  const result = plan([
    "packages/desktop/src/lib/foo.ts",
    "packages/desktop/electron/main/bar.test.ts",
    "packages/desktop/src/assets/logo.png",
  ]);
  assert.equal(result.mode, "scoped");
  assert.deepEqual(commands(result), [
    AGENTS,
    "pnpm run check:provider-boundaries",
    COMPLEXITY,
    ROOT_TESTS,
    "pnpm turbo run format:check lint ts-check knip --filter=@cadencr/desktop --log-order=stream",
    "pnpm --filter @cadencr/desktop exec vitest related --run --passWithNoTests src/lib/foo.ts electron/main/bar.test.ts",
    ...LAST,
  ]);
});

test("deleted desktop files still route to desktop checks but are not traced", () => {
  const result = plan([{ path: "packages/desktop/src/old.ts", deleted: true }]);
  assert.ok(commands(result).some((command) => command.includes("--filter=@cadencr/desktop")));
  assert.ok(!commands(result).some((command) => command.includes("vitest related")));
});

test("vitest config, setup or package.json changes run the full desktop suite", () => {
  for (const path of [
    "packages/desktop/vitest.config.ts",
    "packages/desktop/src/test-setup.ts",
    "packages/desktop/src/test-setup-dom.ts",
    "packages/desktop/src/test/msw-server.ts",
    "packages/desktop/package.json",
  ]) {
    const result = commands(plan([path, "packages/desktop/src/lib/foo.ts"]));
    assert.ok(
      result.includes("pnpm turbo run test --filter=@cadencr/desktop --log-order=stream"),
      path,
    );
    assert.ok(!result.some((command) => command.includes("vitest related")), path);
  }
});

test("desktop shortcut registry changes also check landing, which imports it", () => {
  const result = commands(plan(["packages/desktop/src/lib/shortcuts/entries.ts"]));
  assert.ok(
    result.includes(
      "pnpm turbo run format:check lint ts-check knip --filter=@cadencr/desktop --filter=@cadencr/landing --log-order=stream",
    ),
  );
  assert.ok(result.includes("pnpm turbo run test --filter=@cadencr/landing --log-order=stream"));
});

test("brand changes check brand and both consumers, tracing brand files from desktop", () => {
  const result = commands(plan(["packages/brand/src/tokens.mjs"]));
  assert.ok(
    result.includes(
      "pnpm turbo run format:check lint ts-check knip --filter=@cadencr/desktop --filter=@cadencr/landing --filter=@cadencr/brand --log-order=stream",
    ),
  );
  assert.ok(
    result.includes(
      "pnpm turbo run test --filter=@cadencr/landing --filter=@cadencr/brand --log-order=stream",
    ),
  );
  assert.ok(
    result.at(-3).endsWith("vitest related --run --passWithNoTests ../brand/src/tokens.mjs"),
  );
});

test("a service contract alone also runs the desktop test that reads it", () => {
  for (const [path, reader] of Object.entries(SERVICE_CONTRACTS)) {
    const result = commands(plan([path]));
    assert.ok(result.includes("pnpm --filter @cadencr/service run test"), path);
    assert.ok(
      result.some((command) =>
        command.endsWith(`vitest related --run --passWithNoTests ${reader}`),
      ),
      path,
    );
  }
});

test("brand files outside src/ check only brand", () => {
  const result = commands(plan(["packages/brand/scripts/render.mjs"]));
  assert.ok(
    result.includes(
      "pnpm turbo run format:check lint ts-check knip --filter=@cadencr/brand --log-order=stream",
    ),
  );
  assert.ok(!result.some((command) => command.includes("@cadencr/desktop")));
});

test("tab packages check themselves; desktop UI changes also check tab-kit", () => {
  const sdk = commands(plan(["packages/tab-sdk/src/client.ts"]));
  assert.ok(sdk.includes("pnpm turbo run test --filter=@cadencr/tab-sdk --log-order=stream"));
  const ui = commands(plan(["packages/desktop/src/components/ui/button.tsx"]));
  assert.ok(
    ui.includes(
      "pnpm turbo run format:check lint ts-check knip --filter=@cadencr/desktop --filter=@cadencr/tab-kit --log-order=stream",
    ),
  );
  assert.ok(ui.includes("pnpm turbo run test --filter=@cadencr/tab-kit --log-order=stream"));
  const markdown = commands(plan(["packages/desktop/src/components/markdown/shared/prose.tsx"]));
  assert.ok(markdown.includes("pnpm turbo run test --filter=@cadencr/tab-kit --log-order=stream"));
});

test("staged name-status fields become paths flagged when deleted", () => {
  assert.deepEqual(parseNameStatus(["M", "a.ts", "D", "b.ts", "A", "c.ts"]), [
    { path: "a.ts", deleted: false },
    { path: "b.ts", deleted: true },
    { path: "c.ts", deleted: false },
  ]);
});

test("Rust changes anywhere in the workspace run service fmt, clippy and tests", () => {
  for (const path of [
    "packages/service/src/main.rs",
    "packages/service/migrations/0100_x.sql",
    "packages/opencode-sdk-rs/src/lib.rs",
    "packages/cli-discovery/src/lib.rs",
    "Cargo.lock",
    "rust-toolchain.toml",
  ]) {
    const result = commands(plan([path]));
    assert.deepEqual(result.slice(-7), RUST_AROUND_ROOT_TESTS, path);
    assert.ok(!result.some((command) => command.includes("turbo")), path);
  }
});

test("Rust adds its quick checks before the root script tests, clippy and tests at the end", () => {
  const nonRustPaths = [
    "scripts/check-complexity.mjs",
    "scripts/release.sh",
    "plugins/themes/fjord/theme.json",
    "packages/desktop/src/lib/foo.ts",
    "packages/landing/src/a.ts",
  ];
  const withoutRust = commands(plan(nonRustPaths));
  const beforeRootTests = [AGENTS, "pnpm run check:provider-boundaries", COMPLEXITY_WITH_TESTS];
  assert.deepEqual(withoutRust.slice(0, 4), [...beforeRootTests, ROOT_TESTS]);
  // Rust adds its steps and leaves every other one in place.
  assert.deepEqual(commands(plan(["packages/service/src/x.rs", ...nonRustPaths])), [
    ...beforeRootTests,
    ...RUST_FIRST,
    ...withoutRust.slice(3, -2),
    ...RUST_LAST,
    ...LAST,
  ]);
});

test("service crates, agent contracts, adapters and provider SDKs trigger boundaries and Rust checks", () => {
  for (const path of [
    ...SERVICE_LAYERS.map((layer) => `packages/${layer}/src/lib.rs`),
    "packages/agent-api/src/lib.rs",
    "packages/acp/src/lib.rs",
    "packages/acp-runtime/src/runtime/turn_result.rs",
    "packages/process/Cargo.toml",
    "packages/claude-code/src/session.rs",
    ...providerBoundaryManifest().adapters.map(({ manifest }) => manifest),
    "packages/codex/src/event_loop.rs",
    "packages/opencode/src/questions.rs",
    "packages/host/Cargo.toml",
    "packages/codex-app-server-sdk-rs/src/lib.rs",
    "packages/codex-app-server-sdk-rs/Cargo.toml",
  ]) {
    const result = commands(plan([path]));
    assert.deepEqual(
      result,
      [
        AGENTS,
        "pnpm run check:provider-boundaries",
        ...(path.endsWith(".rs") ? [COMPLEXITY] : []),
        ...RUST_AROUND_ROOT_TESTS,
      ],
      path,
    );
  }
});

test("scripts and workflow changes run the root tests; release inputs add release tests", () => {
  assert.deepEqual(commands(plan(["scripts/doctor.mjs"])), [AGENTS, ROOT_TESTS, ...LAST]);
  assert.deepEqual(commands(plan([".github/workflows/ci.yml"])), [AGENTS, ROOT_TESTS, ...LAST]);
  for (const path of [
    "scripts/release.sh",
    ".github/workflows/desktop-release.yml",
    "homebrew/x.rb",
  ]) {
    assert.ok(labels(plan([path])).includes("release script tests"), path);
  }
});

test("root tooling changes and CADENCR_PRECOMMIT_FULL run everything", () => {
  for (const path of [
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "turbo.json",
    ".oxlintrc.json",
    ".oxfmtrc.json",
    ".husky/pre-commit",
  ]) {
    const result = plan(["README.md", path]);
    assert.equal(result.mode, "full", path);
    assert.equal(result.fresh, false, `${path} may reuse what already passed`);
    assert.ok(commands(result).includes(quoted(FULL)), path);
  }
  const forced = plan(["README.md", "packages/service/src/x.rs"], { full: true });
  assert.equal(forced.mode, "full");
  assert.equal(forced.fresh, true, "asked for by name: nothing is taken from the record");
  assert.deepEqual(commands(forced), [
    AGENTS,
    "pnpm run check:provider-boundaries",
    COMPLEXITY_WITH_TESTS,
    ...RUST_FIRST,
    ROOT_TESTS,
    "pnpm run test:release-scripts",
    PLUGINS[2],
    quoted(FULL),
    ...RUST_LAST,
    ...LAST,
  ]);
});

test("official plugin changes run dedicated checks without application tasks", () => {
  for (const path of [
    "plugins/providers/cursor/src/provider.mjs",
    "plugins/providers/cursor/README.md",
  ]) {
    assert.deepEqual(commands(plan([path])), [AGENTS, ROOT_TESTS, ...PLUGINS.slice(0, 2), ...LAST]);
  }
  assert.deepEqual(commands(plan(["plugins/themes/fjord/theme.json"])), [
    AGENTS,
    ROOT_TESTS,
    PLUGINS[2],
    ...LAST,
  ]);
  assert.deepEqual(commands(plan(["plugins/README.md"])), [
    AGENTS,
    ROOT_TESTS,
    ...PLUGINS,
    ...LAST,
  ]);
  assert.deepEqual(
    commands(plan([{ path: "plugins/providers/cursor/src/old.mjs", deleted: true }])),
    [AGENTS, ROOT_TESTS, ...PLUGINS.slice(0, 2), ...LAST],
  );
});

test("Rust connector sources reuse workspace checks without repeating Cursor checks", () => {
  assert.deepEqual(classifyPath("plugins/providers/cursor/src/proxy/mod.rs"), [
    "other",
    "providerPlugins",
    "rust",
    "complexity",
  ]);
  for (const entries of [
    ["plugins/providers/cursor/src/proxy/mod.rs"],
    ["plugins/providers/cursor/src/proxy/mod.rs", "plugins/providers/cursor/README.md"],
    [{ path: "plugins/providers/cursor/src/proxy/mod.rs", deleted: true }],
  ]) {
    assert.deepEqual(commands(plan(entries)), [AGENTS, COMPLEXITY, ...RUST_AROUND_ROOT_TESTS]);
  }
  for (const path of [
    "plugins/providers/cursor/Cargo.toml",
    "plugins/providers/cursor/tests/fixtures/fake_agent.py",
  ]) {
    assert.deepEqual(classifyPath(path), ["other", "providerPlugins", "rust"]);
    for (const entries of [
      [path],
      [path, "plugins/providers/cursor/README.md"],
      [{ path, deleted: true }],
    ]) {
      const result = commands(plan(entries));
      assert.deepEqual(result, [AGENTS, ...RUST_AROUND_ROOT_TESTS]);
    }
  }
  assert.deepEqual(classifyPath("plugins/providers/cursor/README.md"), [
    "other",
    "providerPlugins",
  ]);
  assert.deepEqual(classifyPath("plugins/providers/cursor/test/fixtures/x.mjs"), [
    "other",
    "providerPlugins",
  ]);
});

test("mixed application and plugin edits union checks without duplicate plugin tests", () => {
  const result = commands(
    plan([
      "plugins/providers/cursor/src/provider.mjs",
      "plugins/providers/cursor/test/provider.test.mjs",
      "plugins/themes/graphite/theme.json",
      "packages/desktop/src/lib/foo.ts",
    ]),
  );
  for (const command of PLUGINS) assert.equal(result.filter((item) => item === command).length, 1);
  assert.ok(result.some((command) => command.includes("--filter=@cadencr/desktop")));
  for (const path of ["package.json", "pnpm-workspace.yaml", "pnpm-lock.yaml"]) {
    const full = commands(plan([path]));
    assert.ok(full.includes(PLUGINS[2]));
    assert.ok(full.includes(quoted(FULL)));
    for (const command of PLUGINS.slice(0, 2)) assert.equal(full.includes(command), false);
  }
});

test("mixed provider scripts and service edits share workspace Rust checks", () => {
  const result = commands(
    plan(["plugins/providers/cursor/scripts/build.mjs", "packages/service/src/main.rs"]),
  );
  assert.deepEqual(result, [
    AGENTS,
    "pnpm run check:provider-boundaries",
    COMPLEXITY,
    ...RUST_AROUND_ROOT_TESTS,
  ]);
});

test("checks do not inherit the hook's git index variables", () => {
  const env = checkEnv({ PATH: "/bin", GIT_INDEX_FILE: ".git/index.lock", GIT_DIR: ".git" });
  assert.deepEqual(env, { PATH: "/bin" });
});

test("formatCommand quotes arguments a shell would split", () => {
  assert.equal(formatCommand(["vitest", "src/a b.ts", "it's"]), `vitest 'src/a b.ts' 'it'\\''s'`);
});

test("the husky hook delegates to this script", () => {
  const hook = readFileSync(new URL("../.husky/pre-commit", import.meta.url), "utf8");
  assert.match(hook, /^node scripts\/pre-commit\.mjs$/m);
});

test("files outside the crates that Rust checks depend on run them, documentation included", () => {
  for (const path of [
    "docs/TELEMETRY.md",
    "packages/desktop/src/lib/visuals/visual-icons.ts",
    "packages/desktop/src/shared/fixtures/renderer-diagnostic.json",
    "plugins/lsp/native-recipes/tsgo.json",
    "plugins/themes/ember/theme.json",
    "tooling/marketplace-registry/examples/lsp/package.node.json",
    ".cargo/config.toml",
    "scripts/cargo-env.mjs",
    "scripts/check-cargo-features.mjs",
    "scripts/rust-tests/record.sh",
  ]) {
    const result = plan([path]);
    assert.equal(result.mode, "scoped", path);
    for (const command of RUST_LAST) assert.ok(commands(result).includes(command), path);
  }
  for (const path of ["plugins/themes/fjord/theme.json", "scripts/rust-tests.test.mjs"]) {
    assert.ok(!classifyPath(path).includes("rust"), path);
  }
});

test("clippy, the Rust tests and the JavaScript checks each get a lane", () => {
  const result = plan(["packages/service/src/x.rs", "packages/desktop/src/lib/foo.ts"]);
  const lanes = Object.fromEntries(result.steps.map(({ label, lane }) => [label, lane]));
  assert.equal(lanes["Rust clippy"], "clippy");
  assert.equal(lanes["Rust tests"], "rust tests");
  assert.equal(lanes["registry tooling tests"], "rust tests", "both build in target/debug");
  assert.equal(lanes["plugin publishing script tests"], "clippy", "beside the root script tests");
  assert.equal(lanes["format, lint, types, knip (desktop)"], "js");
  assert.equal(lanes["desktop tests related to 1 staged file(s)"], "js");
  assert.equal(lanes["root script tests"], undefined);
});

test("every Cargo workspace member routes to the Rust checks", () => {
  for (const path of [
    "packages/registry-publisher/src/github/discovery/deadline.rs",
    "packages/registry-core/src/lib.rs",
    "packages/cli/src/main.rs",
    "packages/plugin-core/Cargo.toml",
  ]) {
    assert.ok(classifyPath(path).includes("rust"), `${path} must run the Rust checks`);
    assert.deepEqual(commands(plan([path])).slice(-7), RUST_AROUND_ROOT_TESTS, path);
  }
  const manifest = readFileSync(new URL("../Cargo.toml", import.meta.url), "utf8");
  for (const member of parseWorkspaceMembers(manifest)) {
    const source = member.startsWith("plugins/") ? `${member}/src/lib.rs` : `${member}/src/x.rs`;
    assert.ok(classifyPath(source).includes("rust"), `${member} is a workspace member`);
  }
  assert.ok(!classifyPath("packages/clipboard/src/x.ts").includes("rust"), "prefix, not substring");
});

test("pnpm updates node_modules once, before the steps, and never from one of them", (t) => {
  const dir = testTempDir(t, "cadencr-precommit-");
  const log = join(dir, "calls");
  const fakePnpm = (status) => {
    const script = `#!/bin/sh\necho "$pnpm_config_verify_deps_before_run $*" >> "${log}"\nexit ${status}\n`;
    writeFileSync(join(dir, "pnpm"), script, { mode: 0o755 });
  };
  const env = { PATH: `${dir}:${process.env.PATH}`, pnpm_config_verify_deps_before_run: "false" };
  fakePnpm(0);
  settleDependencies(plan(["README.md"]), env);
  assert.equal(existsSync(log), false, "no step uses pnpm");
  settleDependencies(plan(["scripts/doctor.mjs"]), env);
  assert.equal(readFileSync(log, "utf8"), "install exec node --version\n");
  fakePnpm(1);
  assert.throws(() => settleDependencies(plan(["scripts/doctor.mjs"]), env), /run `pnpm install`/);
  const prepared = prepareChecks(plan(["scripts/doctor.mjs"]), { log: () => {} });
  assert.equal(prepared.pnpm_config_verify_deps_before_run, "false");
});
