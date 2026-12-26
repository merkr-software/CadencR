import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { parse as parseToml } from "smol-toml";
import { crateDependencies, parseWorkspaceMembers, workspaceMembers } from "./cargo-workspace.mjs";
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
  assert.ok(members.includes("packages/acp"));
  assert.ok(members.includes("packages/acp-runtime"));
  assert.ok(members.includes("packages/process"));
  assert.ok(members.includes("packages/claude-code"));
  assert.ok(members.includes("packages/codex"));
  assert.ok(members.includes("packages/opencode"));
  assert.ok(members.includes("packages/base"));
  assert.ok(members.includes("packages/git"));
  assert.ok(members.includes("packages/agents"));
  assert.ok(members.includes("packages/host"));
  assert.ok(members.includes("packages/service"));
  assert.ok(members.includes("packages/registry-publisher"));
});

const packages = lockedPackages();
const { adapters, sdk, shared } = providerBoundaryManifest();
const runtimes = [
  ["claude-code", "claude-agent-sdk-rs"],
  ["codex", "codex-app-server-sdk-rs"],
  ["opencode", "opencode-sdk-rs"],
];

test("the service links independent host, ACP engine and adapter graphs", () => {
  assert.deepEqual(
    adapters.map(({ name }) => name).sort(),
    runtimes.map(([directory]) => "cadencr-" + directory).sort(),
    "each registered adapter must have an explicit SDK dependency check",
  );
  const dir = (name) => join(import.meta.dirname, "..", "packages", name);
  const graph = (name) =>
    collectPathDependencies(dir(name), (path) => readFileSync(path, "utf8")).map(({ dir }) => dir);
  const service = graph("service");
  assert.ok(service.includes(dir("host")));
  assert.ok(service.includes(dir("acp-runtime")));
  const host = graph("host");
  assert.ok(host.includes(dir("acp")));
  assert.ok(host.includes(dir("base")));
  assert.ok(host.includes(dir("git")));
  assert.ok(host.includes(dir("agents")));
  assert.ok(host.includes(dir("projects")));
  assert.ok(host.includes(dir("conversations")));
  assert.ok(host.includes(dir("mesh")));
  assert.ok(!graph("base").includes(dir("git")), "base depends on git");
  const agents = graph("agents");
  assert.ok(agents.includes(dir("base")));
  for (const name of ["host", "service", "mesh", "conversations", "projects", "acp-runtime", ...runtimes.flat()]) {
    assert.ok(!agents.includes(dir(name)), `agents depends on ${name}`);
  }
  const projects = graph("projects");
  for (const below of ["base", "git", "agents"]) assert.ok(projects.includes(dir(below)), below);
  for (const name of ["host", "service", "mesh", "conversations", "acp-runtime", ...runtimes.flat()]) {
    assert.ok(!projects.includes(dir(name)), `projects depends on ${name}`);
  }
  const conversations = graph("conversations");
  for (const below of ["base", "git", "agents", "projects"]) {
    assert.ok(conversations.includes(dir(below)), below);
  }
  for (const name of ["host", "service", "mesh", "acp-runtime", ...runtimes.flat()]) {
    assert.ok(!conversations.includes(dir(name)), `conversations depends on ${name}`);
  }
  const mesh = graph("mesh");
  for (const below of ["base", "git", "agents", "projects", "conversations"]) {
    assert.ok(mesh.includes(dir(below)), below);
  }
  for (const name of ["host", "service", "acp-runtime", ...runtimes.flat()]) {
    assert.ok(!mesh.includes(dir(name)), `mesh depends on ${name}`);
  }
  for (const below of ["base", "git"]) {
    const deps = graph(below);
    for (const name of ["host", "service", "mesh", "conversations", "projects", "agents", "acp", "acp-runtime", ...runtimes.flat()]) {
      assert.ok(!deps.includes(dir(name)), `${below} depends on ${name}`);
    }
  }
  for (const name of ["service", "acp-runtime", ...runtimes.flat()]) {
    assert.ok(!host.includes(dir(name)), `host depends on ${name}`);
  }
  for (const [adapter, sdk] of runtimes) {
    assert.ok(service.includes(dir(adapter)), `service must link ${adapter}`);
    const deps = graph(adapter);
    assert.ok(deps.includes(dir(sdk)), `${adapter} must link ${sdk}`);
    assert.equal(deps.includes(dir("acp")), adapter === "opencode", adapter);
    assert.ok(!deps.includes(dir("acp-runtime")), adapter);
    assert.ok(!deps.includes(dir("host")), `${adapter} depends on the host`);
  }
});

function isolatedGraph(name, { allowAcp = false } = {}) {
  assert.equal(packages.get(name).version, packages.get("cadencr-service").version, name);
  const graph = lockedDependencies(name);
  for (const dep of graph) {
    assert.doesNotMatch(
      dep,
      /^(cadencr-service|cadencr-host|cadencr-base|cadencr-git|cadencr-agents|cadencr-projects|cadencr-conversations|cadencr-mesh|axum|sqlx|rusqlite)(-|$)/,
    );
    if (!allowAcp) assert.doesNotMatch(dep, /^(agent-client-protocol|cadencr-acp)(-|$)/);
  }
  return graph;
}

function lockedPackages() {
  const lock = parseToml(readFileSync(new URL("../Cargo.lock", import.meta.url), "utf8"));
  const index = new Map();
  for (const pkg of lock.package) {
    // Cargo includes the version in references to ambiguous package names.
    index.set(pkg.name, pkg);
    index.set(`${pkg.name} ${pkg.version}`, pkg);
  }
  return index;
}

// Cargo.lock combines production and test edges. Both OpenCode crates run a
// loopback HTTP fixture. Never drop a production edge, including a renamed
// or target-specific one, or an edge from a different crate.
function usesTestServerOnly({ manifest }) {
  const cargo = parseToml(readFileSync(join(import.meta.dirname, "..", manifest), "utf8"));
  return (
    cargo["dev-dependencies"]?.axum !== undefined &&
    ![...crateDependencies(cargo)].some(([key, spec]) => (spec.package ?? key) === "axum")
  );
}

const testServers = new Set(
  [...sdk, ...adapters]
    .filter(({ name }) => ["opencode-sdk-rs", "cadencr-opencode"].includes(name))
    .filter(usesTestServerOnly)
    .map(({ name }) => name),
);

function lockedDependencies(root) {
  const pending = new Set([root]);
  const names = new Set();
  for (const id of pending) {
    const pkg = packages.get(id);
    assert.ok(pkg, `missing locked package ${id}`);
    names.add(pkg.name);
    for (const dep of pkg.dependencies ?? []) {
      if (testServers.has(pkg.name) && packages.get(dep)?.name === "axum") continue;
      pending.add(dep);
    }
  }
  return names;
}

test("agent contracts and standalone adapters stay independent of the host", () => {
  const crates = [...sdk, ...adapters];
  for (const name of [
    "cadencr-base",
    "cadencr-git",
    "cadencr-agents",
    "cadencr-projects",
    "cadencr-conversations",
    "cadencr-mesh",
    "cadencr-host",
  ]) {
    assert.equal(packages.get(name).version, packages.get("cadencr-service").version, name);
  }
  const api = isolatedGraph("cadencr-agent-api");
  const adapterGraphs = new Map(
    adapters.map(({ name }) => [
      name,
      isolatedGraph(name, { allowAcp: name === "cadencr-opencode" }),
    ]),
  );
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
    assert.equal(adapter.has("cadencr-acp"), name === "cadencr-opencode", name);
    assert.ok(!adapter.has("cadencr-acp-runtime"), name);
    assert.deepEqual(providerCrates(adapter), [name, sdkName].sort());
    const transport = lockedDependencies(sdkName);
    for (const dep of [
      name,
      "cadencr-agent-api",
      "cadencr-service",
      "cadencr-host",
      "cadencr-base",
      "cadencr-git",
      "cadencr-agents",
      "cadencr-projects",
      "cadencr-conversations",
      "cadencr-mesh",
    ]) {
      assert.ok(!transport.has(dep), `${sdkName} depends on ${dep}`);
    }
  }
});

const root = join(import.meta.dirname, "..");
const productionDependencies = workspaceMembers(root).map((member) => {
  const manifest = parseToml(readFileSync(join(root, member, "Cargo.toml"), "utf8"));
  const names = [...crateDependencies(manifest)].map(([key, spec]) => spec.package ?? key);
  return { member, names, name: manifest.package.name, version: manifest.package.version };
});

function productionConsumers(crate) {
  return productionDependencies
    .filter(({ names }) => names.includes(crate))
    .map(({ member }) => member);
}

test("the façade links the ACP engine independently of host and adapters", () => {
  assert.deepEqual(productionConsumers("cadencr-acp-runtime"), ["packages/service"]);
  const runtime = isolatedGraph("cadencr-acp-runtime", { allowAcp: true });
  assert.ok(runtime.has("cadencr-acp"));
  for (const { name } of [...adapters, ...sdk]) {
    assert.ok(!runtime.has(name), name);
  }
  for (const { name } of sdk) {
    assert.ok(!lockedDependencies(name).has("cadencr-acp"), name);
  }
});

test("ACP crates, adapters and transport SDKs follow the service release version", () => {
  // The provider plugin SDK has its own release train.
  const transports = sdk.filter(({ name }) => name !== "cadencr-provider-sdk");
  const release = readFileSync(new URL("./release.sh", import.meta.url), "utf8")
    .split(/^FILES$/m)[0]
    .split("\n");
  const manifests = [...shared, ...adapters, ...transports].map(({ manifest }) => manifest);
  const serviceVersion = packages.get("cadencr-service").version;
  for (const manifest of manifests) {
    const cargo = productionDependencies.find(({ member }) => `${member}/Cargo.toml` === manifest);
    assert.ok(cargo, manifest);
    assert.equal(packages.get(cargo.name).version, serviceVersion, cargo.name);
    assert.equal(cargo.version, serviceVersion, manifest);
    assert.ok(release.includes(manifest), manifest);
  }
});
