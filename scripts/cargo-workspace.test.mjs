import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse as parseToml } from "smol-toml";
import { parseWorkspaceMembers, workspaceMembers } from "./cargo-workspace.mjs";
import { providerBoundaryManifest } from "./check-provider-boundaries.mjs";

test("workspace members are read from [workspace] and globs are refused", () => {
  const manifest = `[package]
name = "x"
members = ["not/this"]

[workspace]
members = [
    "packages/a", # trailing comment
    'packages/b-rs',
]
resolver = "2"
`;
  assert.deepEqual(parseWorkspaceMembers(manifest), ["packages/a", "packages/b-rs"]);
  assert.throws(() => parseWorkspaceMembers('[workspace]\nmembers = ["packages/*"]\n'), /glob/);
  assert.throws(() => parseWorkspaceMembers("[package]\nname = 'x'\n"), /no \[workspace\] members/);
});

test("the repository's own members are explicit paths", () => {
  const members = workspaceMembers(new URL("..", import.meta.url).pathname);
  assert.ok(members.includes("packages/agent-api"));
  assert.ok(members.includes("packages/service"));
  assert.ok(members.includes("packages/registry-publisher"));
});

test("the locked agent API graph excludes the service, server, SQL and provider SDKs", () => {
  const sdkCrates = new Set(providerBoundaryManifest().sdk.map(({ crate }) => crate));
  const lock = parseToml(readFileSync(new URL("../Cargo.lock", import.meta.url), "utf8"));
  const packages = new Map();
  for (const pkg of lock.package) {
    // Cargo includes the version in references to ambiguous package names.
    packages.set(pkg.name, pkg);
    packages.set(`${pkg.name} ${pkg.version}`, pkg);
  }
  const pending = new Set(["cadencr-agent-api"]);
  for (const id of pending) {
    const pkg = packages.get(id);
    assert.ok(pkg, `missing locked package ${id}`);
    assert.ok(!sdkCrates.has(pkg.name.replaceAll("-", "_")), `agent API depends on ${id}`);
    assert.doesNotMatch(
      pkg.name,
      /^(cadencr-service|axum|sqlx|rusqlite|agent-client-protocol)(-|$)/,
    );
    for (const dep of pkg.dependencies ?? []) pending.add(dep);
  }
});
