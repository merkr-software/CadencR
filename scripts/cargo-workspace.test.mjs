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
  assert.ok(members.includes("packages/claude-code"));
  assert.ok(members.includes("packages/codex"));
  assert.ok(members.includes("packages/host"));
  assert.ok(members.includes("packages/service"));
  assert.ok(members.includes("packages/registry-publisher"));
});

const runtimes = [
  ["claude-code", "claude-agent-sdk-rs"],
  ["codex", "codex-app-server-sdk-rs"],
];

test("the service links independent host, turn engine and adapter production graphs", () => {
  const dir = (name) => join(import.meta.dirname, "..", "packages", name);
  const graph = (name) =>
    collectPathDependencies(dir(name), (path) => readFileSync(path, "utf8")).map(({ dir }) => dir);
  const service = graph("service");
  assert.ok(service.includes(dir("host")));
  assert.ok(service.includes(dir("turn-engine")));
  const host = graph("host");
  assert.ok(host.includes(dir("turn-api")));
  for (const name of ["service", "turn-engine", ...runtimes.flat()]) {
    assert.ok(!host.includes(dir(name)), `host depends on ${name}`);
  }
  for (const [adapter, sdk] of runtimes) {
    assert.ok(service.includes(dir(adapter)), `service must link ${adapter}`);
    const deps = graph(adapter);
    assert.ok(deps.includes(dir(sdk)), `${adapter} must link ${sdk}`);
    assert.ok(!deps.includes(dir("host")), `${adapter} depends on the host`);
  }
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

test("agent contracts and standalone adapters stay independent of the host", () => {
  const { sdk, adapters } = providerBoundaryManifest();
  const crates = [...sdk, ...adapters];
  const packages = lockedPackages();
  assert.equal(packages.get("cadencr-host").version, packages.get("cadencr-service").version);
  const api = isolatedGraph(packages, "cadencr-agent-api");
  const adapterGraphs = new Map(adapters.map(({ name }) => [name, isolatedGraph(packages, name)]));
  const providerCrates = (graph) =>
    crates
      .map(({ name }) => name)
      .filter((name) => graph.has(name))
      .sort();
  assert.deepEqual(providerCrates(api), []);
  for (const [directory, sdkName] of runtimes) {
    const name = `cadencr-${directory}`;
    const adapter = adapterGraphs.get(name);
    assert.ok(adapter, `missing registered adapter ${name}`);
    assert.ok(adapter.has("cadencr-agent-api"));
    assert.deepEqual(providerCrates(adapter), [name, sdkName].sort());
    const transport = lockedDependencies(packages, sdkName);
    for (const dep of [name, "cadencr-agent-api", "cadencr-service", "cadencr-host"]) {
      assert.ok(!transport.has(dep), `${sdkName} depends on ${dep}`);
    }
  }
});
