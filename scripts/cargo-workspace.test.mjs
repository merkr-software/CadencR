import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { parse as parseToml } from "smol-toml";
import { parseWorkspaceMembers, workspaceMembers } from "./cargo-workspace.mjs";
import { providerBoundaryManifest } from "./check-provider-boundaries.mjs";
import { collectPathDependencies } from "./service-dev-watch.mjs";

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
  assert.ok(members.includes("packages/codex"));
  assert.ok(members.includes("packages/host"));
  assert.ok(members.includes("packages/service"));
  assert.ok(members.includes("packages/registry-publisher"));
});

test("the service links independent host, turn engine and Codex production graphs", () => {
  const dir = (name) => join(import.meta.dirname, "..", "packages", name);
  const graph = (name) =>
    collectPathDependencies(dir(name), (path) => readFileSync(path, "utf8")).map(({ dir }) => dir);
  const service = graph("service");
  assert.ok(service.includes(dir("host")));
  assert.ok(service.includes(dir("codex")));
  assert.ok(service.includes(dir("turn-engine")));
  const host = graph("host");
  assert.ok(host.includes(dir("turn-api")));
  for (const name of ["codex", "codex-app-server-sdk-rs", "service", "turn-engine"]) {
    assert.ok(!host.includes(dir(name)), `host depends on ${name}`);
  }
  assert.ok(!graph("codex").includes(dir("host")));
});

test("turns depend only on runtime contracts and never pull in a provider or storage", () => {
  const packages = lockedPackages();
  const { sdk, adapters } = providerBoundaryManifest();
  const api = "cadencr-turn-api";
  const engine = "cadencr-turn-engine";
  const contract = isolatedGraph(packages, api);
  const implementation = isolatedGraph(packages, engine);
  assert.ok(contract.has("cadencr-agent-api"));
  assert.ok(implementation.has(api));
  assert.ok(!contract.has(engine));
  assert.ok(!lockedDependencies(packages, "cadencr-agent-api").has(api));
  for (const { name } of [...sdk, ...adapters]) {
    const provider = lockedDependencies(packages, name);
    for (const dependency of [api, engine]) {
      assert.ok(!provider.has(dependency), `${name} depends on ${dependency}`);
    }
    assert.ok(!implementation.has(name), `${engine} depends on ${name}`);
  }
});

function isolatedGraph(packages, name) {
  assert.equal(packages.get(name).version, packages.get("cadencr-service").version, name);
  const graph = lockedDependencies(packages, name);
  for (const dep of graph) {
    assert.doesNotMatch(
      dep,
      /^(cadencr-service|cadencr-host|axum|sqlx|rusqlite|agent-client-protocol)(-|$)/,
    );
  }
  return graph;
}

function lockedPackages() {
  const lock = parseToml(readFileSync(new URL("../Cargo.lock", import.meta.url), "utf8"));
  const packages = new Map();
  for (const pkg of lock.package) {
    // Cargo includes the version in references to ambiguous package names.
    packages.set(pkg.name, pkg);
    packages.set(`${pkg.name} ${pkg.version}`, pkg);
  }
  return packages;
}

function lockedDependencies(packages, root) {
  const pending = new Set([root]);
  const names = new Set();
  for (const id of pending) {
    const pkg = packages.get(id);
    assert.ok(pkg, `missing locked package ${id}`);
    names.add(pkg.name);
    for (const dep of pkg.dependencies ?? []) pending.add(dep);
  }
  return names;
}

test("agent contracts and the standalone Codex adapter stay independent of the host", () => {
  const { sdk, adapters } = providerBoundaryManifest();
  const crates = [...sdk, ...adapters];
  const packages = lockedPackages();
  assert.equal(packages.get("cadencr-host").version, packages.get("cadencr-service").version);
  const api = isolatedGraph(packages, "cadencr-agent-api");
  const codex = isolatedGraph(packages, "cadencr-codex");
  const providerCrates = (graph) =>
    crates
      .map(({ name }) => name)
      .filter((name) => graph.has(name))
      .sort();
  assert.deepEqual(providerCrates(api), []);
  assert.ok(codex.has("cadencr-agent-api"));
  assert.deepEqual(providerCrates(codex), ["cadencr-codex", "codex-app-server-sdk-rs"]);
  const transport = lockedDependencies(packages, "codex-app-server-sdk-rs");
  for (const name of ["cadencr-codex", "cadencr-agent-api", "cadencr-service", "cadencr-host"]) {
    assert.ok(!transport.has(name), `Codex transport depends on ${name}`);
  }
});
