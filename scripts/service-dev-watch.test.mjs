import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import {
  INSTALL_HINT,
  RUN_ARGS,
  buildWatchCommand,
  buildWatchPaths,
  collectPathDependencies,
  executableOnPath,
  parseCratePaths,
  pickWatcher,
} from "./service-dev-watch.mjs";

const SERVICE_MANIFEST = `
[package]
name = "cadencr-service"

[dependencies]
claude-agent-sdk-rs = { path = "../claude-agent-sdk-rs" }
tokio = { version = "1", features = ["full"] }
portable-pty = { path = "vendor/portable-pty" } # vendored

[dependencies.opencode-sdk-rs]
path = "../opencode-sdk-rs"

[target.'cfg(windows)'.dependencies]
win-only = { path = "../win-only" }

[[bin]]
name = "dump-openapi"
path = "src/bin/dump_openapi.rs"

[dev-dependencies]
test-helper = { path = "../test-helper" }
`;

test("parses path dependencies from every non-dev dependency table", () => {
  assert.deepEqual(parseCratePaths(SERVICE_MANIFEST).paths, [
    "../claude-agent-sdk-rs",
    "vendor/portable-pty",
    "../opencode-sdk-rs",
    "../win-only",
  ]);
});

test("resolves dotted keys, quoted paths and target build dependencies", () => {
  const cargo = `
lib.path = '../service/src/host#entry.rs'
dependencies.cadencr-codex.path = "../codex"
[build-dependencies]
builder = { path = "../O'Brien#1" }
[target.'cfg(unix)'.build-dependencies]
platform.path = "../platform"
[target.'cfg(unix)'.dev-dependencies]
unused.path = "../unused"
`;
  assert.deepEqual(parseCratePaths(cargo), {
    lib: "../service/src/host#entry.rs",
    paths: ["../codex", "../O'Brien#1", "../platform"],
  });
});

test("collects transitive path dependencies once each", () => {
  const manifests = {
    "/repo/packages/service/Cargo.toml":
      '[dependencies]\na = { path = "../a" }\nb = { path = "../b" }\n',
    "/repo/packages/a/Cargo.toml": '[dependencies]\nshared = { path = "../shared" }\n',
    "/repo/packages/b/Cargo.toml": '[dependencies]\nshared = { path = "../shared" }\n',
    "/repo/packages/shared/Cargo.toml": '[dependencies]\nserde = "1"\n',
  };
  const dirs = collectPathDependencies("/repo/packages/service", (path) => manifests[path]).map(
    ({ dir }) => dir,
  );

  assert.deepEqual(dirs, ["/repo/packages/a", "/repo/packages/b", "/repo/packages/shared"]);
});

test("watches the service, its migrations, the workspace manifests and every dependency crate", () => {
  const paths = buildWatchPaths({
    repoRoot: "/repo",
    serviceDir: join("/repo", "packages", "service"),
    dependencies: ["/repo/packages/claude-agent-sdk-rs", "/repo/packages/service/vendor/pty"].map(
      (dir) => ({ dir, src: join(dir, "src") }),
    ),
  });

  assert.deepEqual(paths, [
    "src",
    "migrations",
    ".env",
    "Cargo.toml",
    join("..", "..", "Cargo.toml"),
    join("..", "..", "Cargo.lock"),
    join("..", "claude-agent-sdk-rs", "src"),
    join("..", "claude-agent-sdk-rs", "Cargo.toml"),
    join("vendor", "pty", "src"),
    join("vendor", "pty", "Cargo.toml"),
  ]);
});

test("the real watcher covers the host, session transport, turns, agent contracts and adapters", () => {
  const repoRoot = join(import.meta.dirname, "..");
  const serviceDir = join(repoRoot, "packages", "service");
  const dependencies = collectPathDependencies(serviceDir, (path) => readFileSync(path, "utf8"));
  const paths = buildWatchPaths({ repoRoot, serviceDir, dependencies });
  assert.equal(
    dependencies.find(({ dir }) => dir === join(repoRoot, "packages/host")).src,
    join(serviceDir, "src"),
  );
  assert.equal(paths.filter((path) => path === "src").length, 1);
  assert.ok(!paths.includes(join("..", "host", "src")));
  for (const tool of ["watchexec", "cargo-watch"]) {
    const { args } = buildWatchCommand(tool, paths);
    assert.ok(args.includes(join("..", "host", "Cargo.toml")));
    assert.ok(args.includes(join("..", "host", "build.rs")));
    assert.ok(args.includes("src"));
    assert.ok(args.includes("migrations"));
  }
  for (const dependency of [
    "agent-api",
    "acp",
    "acp-runtime",
    "process",
    "claude-code",
    "claude-agent-sdk-rs",
    "codex",
    "codex-app-server-sdk-rs",
    "opencode",
    "opencode-sdk-rs",
    "session-transport",
    "session-transport-api",
    "turn-api",
    "turn-engine",
    "project-mcp",
    "file-search",
    "file-search-api",
    "git-status",
    "git-status-api",
    "mesh-delivery",
    "mesh-delivery-api",
  ]) {
    for (const entry of ["src", "Cargo.toml"]) {
      const path = join("..", dependency, entry);
      assert.ok(paths.includes(path), path);
      for (const tool of ["watchexec", "cargo-watch"]) {
        assert.ok(buildWatchCommand(tool, paths).args.includes(path), `${tool} must watch ${path}`);
      }
    }
  }
});

test("builds a restarting watchexec invocation", () => {
  const { command, args } = buildWatchCommand("watchexec", ["src", ".env"]);

  assert.equal(command, "watchexec");
  assert.deepEqual(args, [
    "--restart",
    "--no-project-ignore",
    "--watch",
    "src",
    "--watch",
    ".env",
    "--",
    "cargo",
    ...RUN_ARGS,
  ]);
});

test("builds the cargo-watch fallback invocation", () => {
  const { command, args } = buildWatchCommand("cargo-watch", ["src", ".env"]);

  assert.equal(command, "cargo");
  assert.deepEqual(args, [
    "watch",
    "--no-vcs-ignores",
    "-w",
    "src",
    "-w",
    ".env",
    "-x",
    "run --bin cadencr-service",
  ]);
});

test("rejects an unknown watcher", () => {
  assert.throws(() => buildWatchCommand("nodemon", ["src"]), /unknown watcher/);
});

test("prefers watchexec, falls back to cargo-watch, else reports nothing", () => {
  assert.equal(
    pickWatcher(() => true),
    "watchexec",
  );
  assert.equal(
    pickWatcher((name) => name === "cargo-watch"),
    "cargo-watch",
  );
  assert.equal(
    pickWatcher(() => false),
    null,
  );
});

test("install hint names both install routes", () => {
  assert.match(INSTALL_HINT, /cargo install watchexec-cli --locked/);
  assert.match(INSTALL_HINT, /brew install watchexec/);
});

test("executableOnPath returns the first executable match and skips non-executable files", () => {
  const root = mkdtempSync(join(tmpdir(), "cadencr-watch-"));
  try {
    for (const dir of ["a", "b", "c"]) mkdirSync(join(root, dir));
    writeFileSync(join(root, "a", "watchexec"), "");
    chmodSync(join(root, "a", "watchexec"), 0o644);
    mkdirSync(join(root, "b", "watchexec"));
    writeFileSync(join(root, "c", "watchexec"), "");
    chmodSync(join(root, "c", "watchexec"), 0o755);
    const env = { PATH: ["", "a", "b", "c"].map((dir) => dir && join(root, dir)).join(delimiter) };
    assert.equal(executableOnPath("watchexec", env, "linux"), join(root, "c", "watchexec"));
    assert.equal(executableOnPath("cargo-watch", env, "linux"), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("executableOnPath tries each PATHEXT extension on Windows", () => {
  const root = mkdtempSync(join(tmpdir(), "cadencr-watch-"));
  try {
    writeFileSync(join(root, "watchexec.EXE"), "");
    const env = { PATH: root, PATHEXT: ".COM;.EXE" };
    assert.equal(executableOnPath("watchexec", env, "win32"), join(root, "watchexec.EXE"));
    assert.equal(executableOnPath("watchexec", { PATH: root, PATHEXT: ".COM" }, "win32"), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
