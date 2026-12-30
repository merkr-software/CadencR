import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { workspaceMembers } from "./cargo-workspace.mjs";
import { SERVICE_ENV } from "./dev-env.mjs";
import {
  CHECK_INPUTS,
  isReadByRust,
  isReadByTabKit,
  SERVICE_CONTRACTS,
} from "./pre-commit-inputs.mjs";

const repoRoot = dirname(import.meta.dirname);
// Paths a Rust test creates in a temporary folder, which happen to exist here too.
const NAMED_IN_A_FIXTURE = new Set([".agents/skills/qa"]);

test("a file no rule names is an input of every check", () => {
  for (const [name, reads] of Object.entries(CHECK_INPUTS)) {
    for (const path of ["something-new.toml", "new-folder/file.txt", "packages/new/src/a.rs"]) {
      if (name === "pluginPublishing" && path.startsWith("packages/")) continue;
      assert.ok(reads(path), `${name}: ${path}`);
    }
  }
});

test("each check ignores what it never reads", () => {
  const { rustTests: rust, desktopTests, pluginPublishing, registryTooling } = CHECK_INPUTS;
  const ignores = (reads, paths) => {
    for (const path of paths) assert.ok(!reads(path), path);
  };
  ignores(rust, [
    "packages/desktop/src/App.tsx",
    "docs/ARCHITECTURE.md",
    "README.md",
    "scripts/doctor.mjs",
    "plugins/themes/fjord/theme.json",
    "pnpm-lock.yaml",
  ]);
  ignores(desktopTests, ["packages/service/src/host.rs", "Cargo.lock", "scripts/doctor.mjs"]);
  ignores(pluginPublishing, ["packages/service/src/host.rs", "packages/desktop/src/App.tsx"]);
  ignores(registryTooling, ["packages/desktop/src/App.tsx", "docs/ARCHITECTURE.md"]);
});

test("each check keeps the files it reads in places it otherwise ignores", () => {
  const { rustTests: rust, desktopTests, registryTooling } = CHECK_INPUTS;
  for (const path of [
    "packages/service/src/host.rs",
    SERVICE_ENV,
    "plugins/providers/cursor/tests/fixtures/fake_agent.py",
    "docs/TELEMETRY.md",
    ".cargo/config.toml",
    "Cargo.lock",
    "rust-toolchain.toml",
    "scripts/rust-tests/run.mjs",
    "scripts/cargo-env.mjs",
    "scripts/check-cargo-features.mjs",
  ]) {
    assert.ok(rust(path), path);
  }
  for (const path of [
    "packages/desktop/src/App.tsx",
    "packages/brand/src/tokens.mjs",
    "packages/service/tests/fixtures/browser-bridge-vector.json",
    "pnpm-lock.yaml",
  ]) {
    assert.ok(desktopTests(path), path);
  }
  assert.ok(registryTooling("packages/registry-core/src/lib.rs"));
  assert.ok(registryTooling("tooling/marketplace-registry/tests/run.mjs"));
});

test("Turborepo reruns the desktop tests when a service contract changes", () => {
  const { tasks } = JSON.parse(readFileSync(join(repoRoot, "turbo.json"), "utf8"));
  for (const [path, reader] of Object.entries(SERVICE_CONTRACTS)) {
    assert.ok(tasks["@cadencr/desktop#test"].inputs.includes(`$TURBO_ROOT$/${path}`), path);
    assert.ok(existsSync(join(repoRoot, path)), path);
    assert.ok(existsSync(join(repoRoot, "packages/desktop", reader)), reader);
  }
});

/** The Rust sources of every workspace member. */
function* rustSources() {
  for (const member of workspaceMembers(repoRoot)) {
    for (const name of readdirSync(join(repoRoot, member), { recursive: true })) {
      if (name.endsWith(".rs") && !name.includes("node_modules")) {
        yield { member, file: join(repoRoot, member, name) };
      }
    }
  }
}

test("every file outside the crates that a Rust source names is one of their inputs", () => {
  const missed = new Set();
  let found = 0;
  for (const { member, file } of rustSources()) {
    // `include_str!("../../x")` starts at the file, `concat!(env!("CARGO_MANIFEST_DIR"), "/../x")`
    // and `Path::join("../x")` at the crate.
    for (const [, path] of readFileSync(file, "utf8").matchAll(/"\/?((?:\.\.\/)+[\w./-]+)"/g)) {
      for (const base of [dirname(file), join(repoRoot, member)]) {
        const target = relative(repoRoot, resolve(base, path));
        if (target.startsWith("..") || target === "" || !existsSync(join(repoRoot, target)))
          continue;
        if (workspaceMembers(repoRoot).some((crate) => `${target}/`.startsWith(`${crate}/`)))
          continue;
        if (NAMED_IN_A_FIXTURE.has(target)) continue;
        found += 1;
        if (!isReadByRust(target) && !isReadByRust(`${target}/`)) missed.add(`${target} (${file})`);
      }
    }
  }
  assert.ok(found > 5, "the search must keep finding the references it is there for");
  assert.deepEqual([...missed], []);
});

/** Every file of the repository that packages/tab-kit compiles, following its imports. */
function tabKitSources() {
  const seen = new Set();
  const queue = readdirSync(join(repoRoot, "packages/tab-kit/src"), { recursive: true })
    .filter((name) => /\.(tsx?|css)$/.test(name) && !/\.test\./.test(name))
    .map((name) => join(repoRoot, "packages/tab-kit/src", name));
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    // `from "x"`, `import "x"`, `import("x")` and `@import "x"`.
    const imports = readFileSync(file, "utf8").matchAll(
      /(?:from|import)\s*\(?\s*["']([^"']+)["']/g,
    );
    for (const [, name] of imports) {
      const target = name.startsWith("@/")
        ? join(repoRoot, "packages/desktop/src", name.slice(2))
        : name.startsWith(".") && resolve(dirname(file), name);
      if (!target) continue;
      const found = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]
        .map((suffix) => target + suffix)
        .find((path) => statSync(path, { throwIfNoEntry: false })?.isFile());
      assert.ok(
        found,
        `${relative(repoRoot, file)} imports ${name}, which this search cannot find`,
      );
      queue.push(found);
    }
  }
  return [...seen].map((file) => relative(repoRoot, file));
}

test("the checks of the tab kit follow every desktop file it compiles", () => {
  const { tasks } = JSON.parse(readFileSync(join(repoRoot, "turbo.json"), "utf8"));
  const inputs = (task) =>
    tasks[`@cadencr/tab-kit#${task}`].inputs.map((input) => input.replace("$TURBO_ROOT$/", ""));
  const matches = (path) => (input) =>
    input.endsWith("/**") ? path.startsWith(input.slice(0, -2)) : path === input;
  const desktop = tabKitSources().filter((path) => path.startsWith("packages/desktop/"));
  assert.ok(desktop.length > 20, "the search must keep finding the files it is there for");
  // Vite reads the compiler options beside the files it transforms.
  const read = [...desktop, "packages/desktop/tsconfig.json"];
  const missed = read.flatMap((path) => [
    ...(isReadByTabKit(path) ? [] : [`isReadByTabKit: ${path}`]),
    ...(CHECK_INPUTS.rustJob(path) ? [] : [`rustJob: ${path}`]),
    ...["build", "test", "ts-check", "knip"]
      .filter((task) => !inputs(task).some(matches(path)))
      .map((task) => `turbo.json ${task}: ${path}`),
  ]);
  assert.deepEqual(missed, []);
});
