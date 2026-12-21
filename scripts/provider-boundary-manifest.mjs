import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { crateDependencies, parseCrateManifest } from "./cargo-workspace.mjs";

export const PROVIDER_ASSEMBLY = "packages/service/src/assembly.rs";

function crateMetadata(root, directory) {
  const manifest = `packages/${directory}/Cargo.toml`;
  const cargo = parseCrateManifest(readFileSync(join(root, manifest), "utf8"));
  const dependencies = new Set();
  for (const [name, spec] of crateDependencies(cargo, { includeDev: true })) {
    dependencies.add(spec.package ?? name);
  }
  return {
    manifest,
    src: `packages/${directory}/src`,
    name: cargo.package.name,
    crate: cargo.package.name.replaceAll("-", "_"),
    dependencies,
  };
}

/// `*-sdk-rs` folders that are not a provider's transport: the custom-tab
/// backend SDK carries the tab backend protocol, which the service speaks
/// for every tab regardless of provider.
const NON_PROVIDER_SDK_DIRS = new Set(["tab-backend-sdk-rs"]);

function providerSdkMetadata(root) {
  return readdirSync(join(root, "packages"), { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        entry.name.endsWith("-sdk-rs") &&
        !NON_PROVIDER_SDK_DIRS.has(entry.name),
    )
    .map((entry) => crateMetadata(root, entry.name));
}

/// Derive the boundary vocabulary from the factory table the service compiles,
/// so adding a built-in automatically extends the scanner.
export function readProviderManifest(root) {
  const registry = readFileSync(join(root, PROVIDER_ASSEMBLY), "utf8");
  const entries = registry.matchAll(
    /\bid:\s*(crate::domain::agents::|cadencr_)([a-z][a-z0-9_]*)::PROVIDER_ID\b/g,
  );
  const modules = [];
  const adapters = [];
  const ids = Array.from(entries, ([, prefix, module]) => {
    modules.push(module);
    let path = `packages/service/src/domain/agents/${module}/mod.rs`;
    if (prefix === "cadencr_") {
      const adapter = crateMetadata(root, module.replaceAll("_", "-"));
      if (adapter.crate !== prefix + module)
        throw new Error(`unexpected adapter crate for ${module}`);
      adapters.push(adapter);
      path = join(adapter.src, "lib.rs");
    }
    const source = readFileSync(join(root, path), "utf8");
    const id = source.match(/\bpub const PROVIDER_ID:\s*&str\s*=\s*"([^"]+)"\s*;/)?.[1];
    if (!id) throw new Error(`could not derive PROVIDER_ID for ${module}`);
    return id;
  });
  if (modules.length === 0) throw new Error("BUILTIN_PROVIDERS contains no provider modules");
  const shared = ["acp", "acp-runtime", "process"].map((directory) =>
    crateMetadata(root, directory),
  );
  return { modules, ids, adapters, sdk: providerSdkMetadata(root), shared };
}
