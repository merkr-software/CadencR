// Fails when testing one crate alone compiles its dependencies with other
// features than the workspace-wide checks do.
//
//   node scripts/check-cargo-features.mjs
//
// Cargo merges the features every selected crate asks for. When
// `cargo test -p cadencr-host` selects fewer of them than `cargo test
// --workspace`, both build their own copy of each crate above the difference,
// the host included: minutes of compilation and gigabytes in target/, at every
// switch between the two. The dev-dependencies of `packages/host` and
// `packages/service` name the features only the workspace would turn on.
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = dirname(dirname(scriptPath));
// The crates developers test alone, and whose rebuild costs minutes.
const CRATES = ["cadencr-host", "cadencr-service"];

/** `package -> feature sets` from `cargo tree --prefix none -f '{p}|{f}'`. Pure. */
export function parseTree(output) {
  const packages = new Map();
  for (const line of output.split("\n")) {
    if (!line.includes("|")) continue;
    const [spec, features] = line.replace(/ \(\*\)$/, "").split("|");
    // `name vX.Y.Z (/path)` or `name vX.Y.Z (proc-macro)`: the first two words identify it.
    const name = spec.split(" ").slice(0, 2).join(" ");
    if (!packages.has(name)) packages.set(name, new Set());
    packages.get(name).add(features);
  }
  return packages;
}

const difference = (left, right) => left.filter((item) => !right.includes(item));

/**
 * The packages `selection` compiles with a feature set the workspace never uses,
 * against the closest one it does. Pure.
 */
export function featureDrift(selection, workspace) {
  const drift = [];
  for (const [name, variants] of selection) {
    const known = [...(workspace.get(name) ?? [])];
    for (const variant of variants) {
      if (known.includes(variant)) continue;
      const own = variant.split(",").filter(Boolean);
      const [closest] = known
        .map((features) => features.split(",").filter(Boolean))
        .map((features) => ({
          missing: difference(features, own),
          extra: difference(own, features),
        }))
        .toSorted((a, b) => a.missing.length + a.extra.length - b.missing.length - b.extra.length);
      drift.push({ name, ...(closest ?? { missing: [], extra: own }) });
    }
  }
  return drift;
}

function cargoTree(selection) {
  const args = ["tree", ...selection, "--locked", "-e", "normal,dev,build"];
  const result = spawnSync("cargo", [...args, "--prefix", "none", "-f", "{p}|{f}"], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim());
  return parseTree(result.stdout);
}

function describe({ name, missing, extra }) {
  const parts = [];
  if (missing.length > 0) parts.push(`lacks ${missing.join(", ")}`);
  if (extra.length > 0) parts.push(`adds ${extra.join(", ")}`);
  return `  ${name}: ${parts.join("; ")}`;
}

function main() {
  const workspace = cargoTree(["--workspace"]);
  let failed = false;
  for (const crate of CRATES) {
    const drift = featureDrift(cargoTree(["-p", crate]), workspace);
    if (drift.length === 0) continue;
    failed = true;
    console.error(`-p ${crate} compiles these packages apart from --workspace:`);
    for (const entry of drift) console.error(describe(entry));
  }
  if (failed) {
    console.error(
      "\nAdd the missing features to the [dev-dependencies] of packages/host and packages/service,\n" +
        "or drop the dev-dependency that turned them on elsewhere.",
    );
    return 1;
  }
  console.log(`Cargo features: ${CRATES.join(" and ")} share the workspace's build.`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`Cargo features: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
