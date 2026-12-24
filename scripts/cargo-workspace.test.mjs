import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { parse as parseToml } from "smol-toml";
import { crateDependencies, parseWorkspaceMembers, workspaceMembers } from "./cargo-workspace.mjs";
import { providerBoundaryManifest } from "./check-provider-boundaries.mjs";
import { collectPathDependencies } from "./service-dev-watch.mjs";

const socketCrates = ["session-transport-api", "session-transport"];
const engines = ["file-search", "git-status", "mesh-delivery"];
const engineCrates = engines.flatMap((name) => [name, `${name}-api`]);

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
  assert.ok(members.includes("packages/host"));
  assert.ok(members.includes("packages/project-mcp"));
  assert.ok(members.includes("packages/service"));
  for (const dir of [...socketCrates, ...engineCrates])
    assert.ok(members.includes(`packages/${dir}`), dir);
  assert.ok(members.includes("packages/registry-publisher"));
});

const packages = lockedPackages();
const { adapters, sdk, shared } = providerBoundaryManifest();
const runtimes = [
  ["claude-code", "claude-agent-sdk-rs"],
  ["codex", "codex-app-server-sdk-rs"],
  ["opencode", "opencode-sdk-rs"],
];

test("the service links independent host, file search, Git status, mesh delivery, project MCP, session transport, turn engine and adapter graphs", () => {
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
  assert.ok(service.includes(dir("turn-engine")));
  assert.ok(service.includes(dir("project-mcp")));
  for (const name of engines) assert.ok(service.includes(dir(name)), name);
  assert.ok(service.includes(dir("acp-runtime")));
  assert.ok(service.includes(dir("session-transport")));
  const host = graph("host");
  assert.ok(host.includes(dir("turn-api")));
  for (const name of engines) assert.ok(host.includes(dir(`${name}-api`)), name);
  assert.ok(host.includes(dir("acp")));
  assert.ok(host.includes(dir("session-transport-api")));
  for (const name of [
    "service",
    "project-mcp",
    ...engines,
    "turn-engine",
    "acp-runtime",
    "session-transport",
    ...runtimes.flat(),
  ]) {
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

test("session socket crates request only WebSocket support from Axum", () => {
  for (const dir of socketCrates) {
    const manifest = new URL(`../packages/${dir}/Cargo.toml`, import.meta.url);
    const { axum } = parseToml(readFileSync(manifest, "utf8")).dependencies;
    assert.equal(axum["default-features"], false, dir);
    assert.deepEqual(axum.features, ["ws"], dir);
  }
});

test("session transport stays independent of storage, turns and providers", () => {
  const api = "cadencr-session-transport-api";
  const transport = "cadencr-session-transport";
  const contract = isolatedGraph(api, { allowAxumWs: true });
  const implementation = isolatedGraph(transport, { allowAxumWs: true });
  assert.ok(implementation.has(api));
  assert.ok(!contract.has(transport));
  assert.ok(!contract.has("cadencr-agent-api"));
  assert.ok(!lockedDependencies("cadencr-agent-api").has(api));
  for (const name of [
    "cadencr-turn-api",
    "cadencr-turn-engine",
    ...[...sdk, ...adapters, ...shared].map(({ name }) => name),
  ]) {
    assert.ok(!implementation.has(name), `${transport} depends on ${name}`);
    const graph = lockedDependencies(name);
    assert.ok(!graph.has(transport) && !graph.has(api), `${name} depends on session transport`);
  }
});

test("turns depend only on runtime contracts and never pull in a provider or storage", () => {
  const api = "cadencr-turn-api";
  const engine = "cadencr-turn-engine";
  const contract = isolatedGraph(api);
  const implementation = isolatedGraph(engine);
  assert.ok(contract.has("cadencr-agent-api"));
  assert.ok(implementation.has(api));
  assert.ok(!contract.has(engine));
  assert.ok(!lockedDependencies("cadencr-agent-api").has(api));
  for (const { name } of [...sdk, ...adapters, ...shared]) {
    const provider = lockedDependencies(name);
    for (const dependency of [api, engine]) {
      assert.ok(!provider.has(dependency), `${name} depends on ${dependency}`);
    }
    assert.ok(!implementation.has(name), `${engine} depends on ${name}`);
  }
});

function isolatedGraph(name, { allowAcp = false, allowAxumWs = false } = {}) {
  assert.equal(packages.get(name).version, packages.get("cadencr-service").version, name);
  const graph = lockedDependencies(name);
  for (const dep of graph) {
    // The workspace lock includes axum-macros even for the WebSocket-only crates.
    if (allowAxumWs && ["axum", "axum-core", "axum-macros"].includes(dep)) continue;
    assert.doesNotMatch(dep, /^(cadencr-service|cadencr-host|axum|sqlx|rusqlite)(-|$)/);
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
  assert.equal(packages.get("cadencr-host").version, packages.get("cadencr-service").version);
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
    for (const dep of [name, "cadencr-agent-api", "cadencr-service", "cadencr-host"]) {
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

test("the matcher stays behind the file search contract", () => {
  assert.deepEqual(productionConsumers("nucleo-matcher"), ["packages/file-search"]);
  assert.ok(!lockedDependencies("cadencr-file-search-api").has("nucleo-matcher"));
});

// Cargo.lock includes dev-dependencies. With this one, every engine edit would
// rebuild the host's unit tests.
test("host unit tests do not build the file search engine", () => {
  assert.ok(
    !lockedDependencies("cadencr-host").has("cadencr-file-search"),
    "test host and engine together in packages/service/tests/integration/editor_search.rs",
  );
});

for (const name of engines) {
  test(`only the service links ${name}, independent of host, peers and storage`, () => {
    const engine = `cadencr-${name}`;
    const api = `${engine}-api`;
    assert.deepEqual(productionConsumers(engine), ["packages/service"]);
    assert.deepEqual(productionConsumers(api).sort(), ["packages/host", `packages/${name}`].sort());
    const implementation = isolatedGraph(engine);
    assert.ok(implementation.has(api));
    assert.ok(!isolatedGraph(api).has(engine));
    for (const dep of implementation) {
      if (dep !== api && dep !== engine)
        assert.doesNotMatch(
          dep,
          /^(cadencr-|rmcp$|tokio$|reqwest$|rustls$|libsqlite3-sys$|.*-sdk-rs$)/,
        );
    }
  });
}

test("only the service links the pure project MCP commands in production", () => {
  const name = "cadencr-project-mcp";
  assert.deepEqual(productionConsumers(name), ["packages/service"]);
  const graph = isolatedGraph(name);
  for (const dep of graph) {
    if (dep !== name) assert.doesNotMatch(dep, /^(cadencr-|rmcp$|tokio$|reqwest$|.*-sdk-rs$)/);
  }
});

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

test("ACP crates, adapters, transport SDKs, session transport, file search, Git status, mesh delivery and project MCP follow the service release version", () => {
  // The provider plugin SDK has its own release train.
  const transports = sdk.filter(({ name }) => name !== "cadencr-provider-sdk");
  const release = readFileSync(new URL("./release.sh", import.meta.url), "utf8")
    .split(/^FILES$/m)[0]
    .split("\n");
  const manifests = [
    ...[...shared, ...adapters, ...transports].map(({ manifest }) => manifest),
    ...[...socketCrates, ...engineCrates, "project-mcp"].map((dir) => `packages/${dir}/Cargo.toml`),
  ];
  const serviceVersion = packages.get("cadencr-service").version;
  for (const manifest of manifests) {
    const cargo = productionDependencies.find(({ member }) => `${member}/Cargo.toml` === manifest);
    assert.ok(cargo, manifest);
    assert.equal(packages.get(cargo.name).version, serviceVersion, cargo.name);
    assert.equal(cargo.version, serviceVersion, manifest);
    assert.ok(release.includes(manifest), manifest);
  }
});
