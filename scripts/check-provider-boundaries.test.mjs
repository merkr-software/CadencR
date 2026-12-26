import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  productionLines,
  providerBoundaryManifest,
  scanProviderBoundaries,
  stringLiterals,
} from "./check-provider-boundaries.mjs";
import { SERVICE_LAYERS } from "./cargo-workspace.mjs";

test("stringLiterals ignores comments and finds exact provider ids", () => {
  assert.deepEqual(stringLiterals('let provider = "claude_code"; // "opencode"'), ["claude_code"]);
  assert.deepEqual(stringLiterals('const value = "not-opencode";'), ["not-opencode"]);
  assert.deepEqual(
    stringLiterals('let value: Cow<\'static, str> = Cow::Borrowed("opencode");', ".rs"),
    ["opencode"],
    "a Rust lifetime must not mask a later string literal",
  );
});

test("productionLines omits cfg-test blocks but resumes after cfg-test declarations", () => {
  const source = [
    'const LIVE: &str = "claude_code";',
    "#[cfg(test)]",
    "mod tests {",
    '  const FIXTURE: &str = "opencode";',
    "}",
    "#[cfg(test)]",
    "mod fixture;",
    'const ALSO_LIVE: &str = "codex_cli";',
  ].join("\n");
  const kept = productionLines(source, ".rs").map(({ text }) => text);
  assert.deepEqual(kept, [
    'const LIVE: &str = "claude_code";',
    'const ALSO_LIVE: &str = "codex_cli";',
  ]);
});

test("the repository has no unreviewed provider ids or dependencies", () => {
  assert.deepEqual(scanProviderBoundaries(), []);
});

function registryFixture(context) {
  const root = mkdtempSync(join(tmpdir(), "cadencr-provider-boundaries-"));
  context.after(() => rmSync(root, { force: true, recursive: true }));
  const write = (path, source) => {
    const absolute = join(root, path);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, source);
  };
  write(
    "packages/service/src/assembly/mod.rs",
    "static BUILTIN_PROVIDERS: &[BuiltinProvider] = &[BuiltinProvider { id: cadencr_acme::PROVIDER_ID }];",
  );
  write("packages/agents/src/providers/registry.rs", "use crate::acme::Adapter;");
  write(
    "packages/agents/src/acme/mod.rs",
    'use cadencr_agent_api::adapter;\npub const PROVIDER_ID: &str = "acme_cli";',
  );
  write("packages/acme/Cargo.toml", '[package]\nname = "cadencr-acme"');
  write(
    "packages/acme/src/lib.rs",
    'pub const PROVIDER_ID: &str = "acme_cli";\nuse acme_sdk_rs::Client;\nuse cadencr_service::AppState;\nuse cadencr_acp::AcpClient;\nuse cadencr_acp_runtime::runtime;',
  );
  write(
    "packages/acme-sdk-rs/src/lib.rs",
    "use cadencr_acme::Adapter;\nuse cadencr_agent_api::adapter::RuntimeEvent;",
  );
  write(
    "packages/service/src/shared/leak.rs",
    [
      "use crate::domain::agents::{",
      "    acme,",
      "    adapter::RuntimeError,",
      "};",
      "fn direct() { let _ = acme_sdk_rs::Client; }",
      'const LOG: &str = "cadencr_acme=info"; use cadencr_acme::Adapter;',
    ].join("\n"),
  );
  write("packages/agents/src/shared_relative.rs", "fn leak() { let _ = super::acme::Adapter; }");
  // Every layer reaches for every crate, to see which ones are refused.
  for (const layer of SERVICE_LAYERS) {
    const crates = ["acp", "acp_runtime", "acme", "host", "service", ...SERVICE_LAYERS];
    write(
      `packages/${layer}/src/lib.rs`,
      `${crates.map((name) => `use cadencr_${name}::item;`).join("\n")}\nconst ID: &str = "acme_cli";`,
    );
  }
  write("packages/mesh/src/test_support.rs", 'pub const PROVIDER: &str = "acme_cli";');
  write("packages/service/src/api/agents.rs", "use cadencr_agents::{acme, runtime};");
  write("packages/desktop/src/leak.ts", 'export const provider = "acme_cli";');
  write(
    "packages/agent-api/src/adapter.rs",
    'use acme_sdk_rs::Client;\nconst PROVIDER: &str = "acme_cli";',
  );
  write(
    "packages/acme-sdk-rs/Cargo.toml",
    '[package]\nname = "acme-sdk-rs"\n[dependencies]\ncadencr-service = { path = "../service" }\nrenamed = { package = "cadencr-acme", path = "../acme" }\n',
  );

  for (const directory of ["acp", "acp-runtime", "process"]) {
    write(
      `packages/${directory}/Cargo.toml`,
      `[package]\nname = "cadencr-${directory}"\n[dependencies]\nother = { package = "acme-sdk-rs", path = "../acme-sdk-rs" }`,
    );
    write(
      `packages/${directory}/src/lib.rs`,
      'use cadencr_host::State;\nuse cadencr_acme::Adapter;\nconst ID:&str = "acme_cli";',
    );
  }
  return root;
}

test("new registry entries extend id and grouped-import enforcement automatically", (context) => {
  const root = registryFixture(context);
  assert.deepEqual(providerBoundaryManifest(root).modules, ["acme"]);
  assert.deepEqual(providerBoundaryManifest(root).ids, ["acme_cli"]);
  const violations = scanProviderBoundaries(root);
  const dependencies = (file) =>
    violations
      .filter(({ path, kind }) => path === file && kind === "dependency")
      .map(({ providerId }) => providerId)
      .sort();
  assert.deepEqual(
    dependencies("packages/acme-sdk-rs/src/lib.rs"),
    ["cadencr_acme", "cadencr_agent_api"],
    "the transport must reject imports of adapter behavior and runtime contracts",
  );
  assert.deepEqual(
    dependencies("packages/acme-sdk-rs/Cargo.toml"),
    ["cadencr-acme", "cadencr-service"],
    "renaming a dependency cannot put adapter behavior in the SDK",
  );
  assert.deepEqual(
    dependencies("packages/acme/src/lib.rs"),
    ["cadencr_acp", "cadencr_acp_runtime", "cadencr_service"],
    "only the OpenCode adapter may use the ACP client and no adapter may use the engine",
  );
  assert.deepEqual(
    dependencies("packages/service/src/shared/leak.rs"),
    ["acme", "acme_sdk_rs", "cadencr_acme"],
    "a direct adapter crate import may not bypass the service boundary",
  );
  const refused = (layer) => dependencies(`packages/${layer}/src/lib.rs`);
  const outside = [
    "cadencr_acme",
    "cadencr_acp",
    "cadencr_acp_runtime",
    "cadencr_host",
    "cadencr_service",
  ];
  for (const [index, layer] of SERVICE_LAYERS.entries()) {
    const above = SERVICE_LAYERS.slice(index + 1).map((name) => `cadencr_${name}`);
    const mayUse = layer === "agents" ? ["cadencr_acp"] : [];
    assert.deepEqual(
      refused(layer),
      [...outside, ...above].filter((name) => !mayUse.includes(name)).sort(),
      `${layer} may use the layers below it, and only agents the ACP client`,
    );
    assert.ok(
      violations.some(
        ({ path, providerId }) =>
          path === `packages/${layer}/src/lib.rs` && providerId === "acme_cli",
      ),
      `${layer} names no provider`,
    );
  }
  // The order itself, spelled out where a swap would go unnoticed.
  assert.ok(refused("git").includes("cadencr_agents"), "git may use the base only");
  assert.ok(refused("plugins").includes("cadencr_mesh"), "plugins may not use mesh");
  assert.ok(!refused("mesh").includes("cadencr_plugins"), "mesh sits above plugins");
  assert.ok(refused("mesh").includes("cadencr_schedules"), "mesh may not use schedules");
  assert.ok(
    !violations.some(({ path }) => path === "packages/mesh/src/test_support.rs"),
    "fixtures may name a provider, as tests do",
  );
  assert.deepEqual(dependencies("packages/agents/src/acme/mod.rs"), []);
  assert.deepEqual(
    dependencies("packages/service/src/api/agents.rs"),
    ["acme"],
    "a provider module is out of reach through the crate name too",
  );
  assert.deepEqual(
    violations
      .filter(({ path }) => path === "packages/agent-api/src/adapter.rs")
      .map(({ providerId }) => providerId)
      .sort(),
    ["acme_cli", "acme_sdk_rs"],
    "the agent contracts reject provider ids and SDK imports",
  );
  assert.ok(
    violations.some(
      ({ path, providerId, kind }) =>
        path.endsWith("providers/registry.rs") && providerId === "acme" && kind === "dependency",
    ),
    "only the assembly may import concrete adapters into the registry",
  );
  assert.ok(
    violations.some(
      ({ path, providerId, kind }) =>
        path.endsWith("agents/src/shared_relative.rs") &&
        providerId === "acme" &&
        kind === "dependency",
    ),
    "relative provider-module imports must be rejected",
  );
  assert.ok(
    violations.some(
      ({ path, providerId, kind }) =>
        path.endsWith("desktop/src/leak.ts") && providerId === "acme_cli" && kind === undefined,
    ),
    "new provider ids must be rejected outside approved boundaries",
  );
});

test("ACP contracts, engine and process code reject named providers, SDK aliases and the host", (context) => {
  const violations = scanProviderBoundaries(registryFixture(context));
  for (const directory of ["acp", "acp-runtime", "process"]) {
    assert.deepEqual(
      violations
        .filter(({ path }) => path.startsWith(`packages/${directory}/`))
        .map(({ providerId }) => providerId)
        .sort(),
      ["acme-sdk-rs", "acme_cli", "cadencr_acme", "cadencr_host"],
    );
  }
});

test("the custom-tab backend SDK is not treated as a provider SDK", () => {
  const crates = providerBoundaryManifest().sdk.map(({ crate }) => crate);
  assert.ok(!crates.includes("cadencr_tab_backend"), crates.join(", "));
  assert.ok(crates.length > 0, "provider SDK crates must still be collected");
});
