import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { parse as parseToml } from "smol-toml";
import { parse as parseYaml } from "yaml";

const root = resolve(import.meta.dirname, "..");
const read = (path) => readFileSync(join(root, path), "utf8");
const json = (path) => JSON.parse(read(path));
const workflow = (name) => parseYaml(read(`.github/workflows/${name}.yml`));

test("local packaging preserves release semantics with an isolated, cheaper profile", () => {
  const { profile } = parseToml(read("Cargo.toml"));
  assert.equal(profile.local.inherits, "release");
  assert.equal(profile.local.lto, false);
  assert.ok(profile.local["codegen-units"] > 1);
  assert.equal(profile.local["debug-assertions"], undefined);
  assert.equal(profile.release["debug-assertions"], undefined);
  assert.equal(profile.release.lto, "thin");
  assert.equal(profile.release["codegen-units"], 1);
  assert.equal(profile.release.panic, undefined, "keep unwind for task panic boundaries");
});

test("the macOS Turbo graph builds the local sidecar without a redundant release build", () => {
  const dry = JSON.parse(
    execFileSync(
      process.execPath,
      [
        join(root, "node_modules/turbo/bin/turbo"),
        "run",
        "build:local",
        "--filter=@cadencr/desktop",
        "--dry=json",
      ],
      { cwd: root, encoding: "utf8", env: { ...process.env, TURBO_TELEMETRY_DISABLED: "1" } },
    ),
  );
  const desktop = dry.tasks.find((task) => task.taskId === "@cadencr/desktop#build:local");
  assert.ok(desktop.dependencies.includes("@cadencr/service#build:local"));
  assert.ok(!dry.tasks.some((task) => task.taskId === "@cadencr/service#build"));
  const service = dry.tasks.find((task) => task.taskId === "@cadencr/service#build:local");
  assert.equal(service.resolvedTaskDefinition.cache, false);
  assert.match(service.command, /--profile local --bin cadencr-service/);
});

test("Linux local packaging uses the same profile; production only builds the shipped binary", () => {
  const service = json("packages/service/package.json").scripts;
  const desktop = json("packages/desktop/package.json").scripts;
  assert.match(desktop["build:local:linux"], /@cadencr\/service build:local &&/);
  assert.match(service.build, /--locked --release --bin cadencr-service/);
  assert.match(
    read("packages/service/scripts/build-macos-sidecars.mjs"),
    /"--bin", "cadencr-service"/,
  );
  assert.match(desktop.build, /@cadencr\/service build:sidecars/);
});

test("binary staging reads the selected profile and never silently packages a stale release", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cadencr-build-profiles-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = join(dir, "packages/service");
  mkdirSync(cwd, { recursive: true });
  const target = join(dir, "target");
  for (const profile of ["release", "local", "debug"]) {
    mkdirSync(join(target, profile), { recursive: true });
    writeFileSync(join(target, profile, "cadencr-service"), profile);
  }
  const run = (profile) =>
    spawnSync(
      process.execPath,
      [join(root, "packages/service/scripts/copy-service-binary.mjs"), profile],
      { cwd, env: { ...process.env, CARGO_TARGET_DIR: target }, encoding: "utf8" },
    );
  const staged = join(dir, "packages/desktop/resources/bin");
  for (const profile of ["release", "local", "debug"]) {
    const result = run(profile);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(join(staged, "cadencr-service"), "utf8"), profile);
    assert.equal(readFileSync(join(staged, process.arch, "cadencr-service"), "utf8"), profile);
  }
  assert.notEqual(run("typo").status, 0);
  rmSync(join(target, "local/cadencr-service"));
  assert.notEqual(run("local").status, 0);
  assert.equal(readFileSync(join(staged, "cadencr-service"), "utf8"), "debug");
});

test("release caches are seeded on main using matching runners, profiles and target layouts", () => {
  const warm = workflow("release-rust-cache");
  assert.deepEqual(warm.on.push.branches, ["main"]);
  assert.equal(warm.jobs.warm.if, "github.ref == 'refs/heads/main'");
  assert.deepEqual(warm.permissions, { contents: "read" });
  const steps = warm.jobs.warm.steps;
  const cache = steps.find((step) => step.uses?.startsWith("Swatinem/rust-cache@"));
  assert.ok(
    steps.findIndex((step) => step.run === "rustup toolchain install") < steps.indexOf(cache),
  );
  assert.equal(cache.with["shared-key"], "desktop-release-${{ matrix.os }}");
  assert.equal(cache.with["cache-workspace-crates"], undefined);
  const build = steps.find((step) => step.name === "Compile release dependencies");
  assert.match(build.run, /--locked --release -p cadencr-service --lib --target/);
  assert.match(build.run, /--locked --release -p cadencr-service --lib\n/);
  assert.doesNotMatch(JSON.stringify(warm), /secrets\./);

  for (const [name, job] of [
    ["desktop-release", "release"],
    ["desktop-linux-release", "build"],
  ]) {
    const release = workflow(name).jobs[job];
    assert.ok(warm.jobs.warm.strategy.matrix.os.includes(release["runs-on"]));
    const restored = release.steps.find((step) => step.uses?.startsWith("Swatinem/rust-cache@"));
    assert.equal(restored.uses, cache.uses);
    assert.equal(restored.with["shared-key"], `desktop-release-${release["runs-on"]}`);
    assert.equal(restored.with["save-if"], "false", "avoid caches stranded on version tags");
    assert.ok(
      release.steps.indexOf(restored) <
        release.steps.findIndex((step) => step.name?.startsWith("Build Rust")),
    );
  }
});

test("cache warming compiles both macOS targets serially and the Linux host, stopping on failure", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cadencr-cache-warm-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = join(dir, "calls");
  for (const command of ["pnpm", "rustup"]) {
    writeFileSync(
      join(dir, command),
      `#!/bin/sh
printf '${command}:%s\\n' "$*" >> "$CALL_LOG"
exit "${command === "pnpm" ? "$BUILD_EXIT" : "0"}"
`,
      { mode: 0o755 },
    );
  }
  const step = workflow("release-rust-cache").jobs.warm.steps.find(
    (entry) => entry.name === "Compile release dependencies",
  );
  const base = "pnpm:rust -- build --locked --release -p cadencr-service --lib";
  for (const os of ["macOS", "Linux"]) {
    for (const exitCode of [0, 23]) {
      writeFileSync(calls, "");
      const env = {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        RUNNER_OS: os,
        CALL_LOG: calls,
        BUILD_EXIT: String(exitCode),
      };
      delete env.BASH_ENV;
      const result = spawnSync("bash", ["-eo", "pipefail", "-c", step.run], {
        env,
        encoding: "utf8",
      });
      assert.equal(result.status, exitCode, result.stderr);
      const expected =
        os === "Linux"
          ? [base]
          : [
              "rustup:target add aarch64-apple-darwin x86_64-apple-darwin",
              `${base} --target aarch64-apple-darwin`,
              ...(exitCode === 0 ? [`${base} --target x86_64-apple-darwin`] : []),
            ];
      assert.deepEqual(readFileSync(calls, "utf8").trim().split("\n"), expected);
    }
  }
});

test("macOS signing skips static resources and framework symlinks without bypassing Mach-O code", async () => {
  const { createRequire } = await import("node:module");
  const desktopRequire = createRequire(join(root, "packages/desktop/package.json"));
  const { MacTargetHelper } = desktopRequire("app-builder-lib/out/mac/MacTargetHelper");

  const local = parseYaml(read("packages/desktop/electron-builder.local.yml"));
  const release = parseYaml(read("packages/desktop/electron-builder.yml"));

  assert.equal(
    local.mac.identity,
    undefined,
    "local builds keep certificate discovery so macOS UNUserNotificationCenter keeps a stable identity",
  );
  assert.equal(local.mac.timestamp, "none", "local builds must not hit Apple's timestamp server");
  assert.equal(local.mac.hardenedRuntime, false);
  assert.equal(release.mac.identity, undefined, "release builds must keep certificate discovery");
  assert.equal(
    release.mac.timestamp,
    undefined,
    "release builds keep Apple's timestamp for notarization",
  );
  assert.equal(release.mac.hardenedRuntime, true);
  assert.ok(Array.isArray(release.mac.signIgnore));
  assert.deepEqual(
    local.mac.signIgnore,
    release.mac.signIgnore,
    "local and release configs must keep identical signIgnore rules",
  );

  // Exercise electron-builder's real MacTargetHelper plumbing rather than
  // re-implementing regex matching or timestamp forwarding.
  const appPath = "/tmp/Cadencr.app";
  const buildOptions = async (config) => {
    const helper = new MacTargetHelper({
      config: { electronVersion: "42.0.0" },
      platformSpecificBuildOptions: config.mac,
      resourceList: Promise.resolve([]),
      info: { buildResourcesDir: join(root, "packages/desktop/build") },
    });
    return helper.buildSignOptions(appPath, null, "distribution", false, config.mac, null, null);
  };

  const localOpts = await buildOptions(local);
  const releaseOpts = await buildOptions(release);
  assert.equal(localOpts.optionsForFile(appPath).timestamp, "none");
  assert.equal(localOpts.optionsForFile(appPath).hardenedRuntime, false);
  assert.equal(releaseOpts.optionsForFile(appPath).timestamp, undefined);
  assert.equal(releaseOpts.optionsForFile(appPath).hardenedRuntime, true);

  const rendererResource = release.extraResources.find((entry) => entry.from === "out/renderer");
  assert.ok(rendererResource?.to, "extraResources must stage out/renderer");
  const rendererPrefix = `${appPath}/Contents/Resources/${rendererResource.to}`;

  const preSignedBinaries = [
    `${appPath}/Contents/Resources/cadencr-service`,
    `${appPath}/Contents/Resources/bin/cadencr`,
  ];
  const staticAssets = [
    `${rendererPrefix}/index.html.br`,
    `${rendererPrefix}/assets/NotoSansJP-subset.woff2`,
    `${rendererPrefix}/pdfjs/wasm/openjpeg.wasm`,
    `${appPath}/Contents/Resources/app.asar`,
    `${appPath}/Contents/Resources/icon.icns`,
    `${appPath}/Contents/Resources/icons/512x512.png`,
    `${appPath}/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/en.lproj/locale.pak`,
    `${appPath}/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/MainMenu.nib`,
    `${appPath}/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/icudtl.dat`,
    `${appPath}/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/v8_context_snapshot.arm64.bin`,
    `${appPath}/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/v8_context_snapshot.x86_64.bin`,
  ];
  const frameworkSymlinks = [
    `${appPath}/Contents/Frameworks/Electron Framework.framework/Electron Framework`,
    `${appPath}/Contents/Frameworks/Electron Framework.framework/Libraries/libffmpeg.dylib`,
    `${appPath}/Contents/Frameworks/Electron Framework.framework/Resources/en.lproj/locale.pak`,
    `${appPath}/Contents/Frameworks/Electron Framework.framework/Versions/Current/Electron Framework`,
    `${appPath}/Contents/Frameworks/Electron Framework.framework/Versions/Current/Resources/icudtl.dat`,
    `${appPath}/Contents/Frameworks/Squirrel.framework/Resources/ShipIt`,
    `${appPath}/Contents/Frameworks/Squirrel.framework/Versions/Current/Resources/ShipIt`,
  ];
  const signedCode = [
    `${appPath}/Contents/MacOS/Cadencr`,
    `${appPath}/Contents/Resources/native/mac-window.node`,
    `${appPath}/Contents/Resources/renderer.node`,
    `${appPath}/Contents/Frameworks/Cadencr Helper.app`,
    `${appPath}/Contents/Frameworks/Cadencr Helper (Renderer).app/Contents/MacOS/Cadencr Helper (Renderer)`,
    `${appPath}/Contents/Frameworks/Electron Framework.framework`,
    `${appPath}/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework`,
    `${appPath}/Contents/Frameworks/Electron Framework.framework/Versions/A/Helpers/chrome_crashpad_handler`,
    `${appPath}/Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libffmpeg.dylib`,
    `${appPath}/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/helper.dylib`,
    `${appPath}/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/foo.bin.dylib`,
    `${appPath}/Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/foo_pak`,
    `${appPath}/Contents/Frameworks/Squirrel.framework`,
    `${appPath}/Contents/Frameworks/Squirrel.framework/Versions/A/Resources/ShipIt`,
    `${appPath}/Contents/Frameworks/Mantle.framework`,
    `${appPath}/Contents/Frameworks/Mantle.framework/Versions/A/Mantle`,
  ];

  for (const file of preSignedBinaries) {
    assert.equal(
      releaseOpts.ignore(file),
      true,
      `should skip sidecar signed in after-pack: ${file}`,
    );
  }
  for (const file of staticAssets) {
    assert.equal(releaseOpts.ignore(file), true, `should ignore non-Mach-O asset: ${file}`);
  }
  for (const file of frameworkSymlinks) {
    assert.equal(releaseOpts.ignore(file), true, `should ignore framework symlink alias: ${file}`);
  }
  for (const file of signedCode) {
    assert.equal(releaseOpts.ignore(file), false, `must still sign executable/bundle: ${file}`);
  }
});
