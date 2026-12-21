import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";

export const PROVIDER_ASSEMBLY =
  "packages/service/src/domain/agents/providers/registry/assembly.rs";

function crateMetadata(root, directory) {
  const manifest = `packages/${directory}/Cargo.toml`;
  const cargo = parseToml(readFileSync(join(root, manifest), "utf8"));
  const dependencies = new Set();
  for (const scope of [cargo, ...Object.values(cargo.target ?? {})]) {
    for (const table of ["dependencies", "dev-dependencies", "build-dependencies"]) {
      for (const [name, spec] of Object.entries(scope[table] ?? {})) {
        dependencies.add(spec.package ?? name);
      }
    }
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
  const modules = [
    ...registry.matchAll(/\bid:\s*crate::domain::agents::([a-z][a-z0-9_]*)::PROVIDER_ID\b/g),
  ].map((match) => match[1]);
  if (modules.length === 0) throw new Error("BUILTIN_PROVIDERS contains no provider modules");

  const uniqueModules = [...new Set(modules)];
  const adapters = [];
  const ids = uniqueModules.map((module) => {
    let source = readFileSync(
      join(root, `packages/service/src/domain/agents/${module}/mod.rs`),
      "utf8",
    );
    // A standalone adapter keeps the service module as its re-export boundary.
    const reexport = source.match(/\bpub use (\w+)::(?:PROVIDER_ID|\{[^}]*\bPROVIDER_ID\b)/);
    if (reexport) {
      const adapter = crateMetadata(root, module);
      if (adapter.crate !== reexport[1]) throw new Error(`unexpected adapter crate for ${module}`);
      adapters.push(adapter);
      source = readFileSync(join(root, adapter.src, "lib.rs"), "utf8");
    }
    const id = source.match(/\bpub const PROVIDER_ID:\s*&str\s*=\s*"([^"]+)"\s*;/)?.[1];
    if (!id) throw new Error(`could not derive PROVIDER_ID for ${module}`);
    return id;
  });
  return { modules: uniqueModules, ids, adapters, sdk: providerSdkMetadata(root) };
}
