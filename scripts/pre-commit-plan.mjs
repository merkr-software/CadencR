// Pure routing rules for scripts/pre-commit.mjs: staged paths in, ordered steps out.
// Re-exported from scripts/pre-commit.mjs so existing callers and tests import from one place.
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { SERVICE_LAYERS, workspaceMembers } from "./cargo-workspace.mjs";
import { isReadByRust, SERVICE_CONTRACTS } from "./pre-commit-inputs.mjs";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

const JS_PACKAGES = {
  desktop: "@cadencr/desktop",
  landing: "@cadencr/landing",
  brand: "@cadencr/brand",
  "tab-sdk": "@cadencr/tab-sdk",
  "tab-kit": "@cadencr/tab-kit",
};
// Their checks are the Rust steps, which cover the whole Cargo workspace.
const NOT_RUST = ["!@cadencr/service", "!@cadencr/cli"];
const RUST_ROOT_FILES = new Set([
  "Cargo.toml",
  "Cargo.lock",
  "rust-toolchain.toml",
  "rustfmt.toml",
  "clippy.toml",
  "deny.toml",
]);
const RUST_PLUGIN = /^plugins\/providers\/[^/]+\/(?:Cargo\.toml$|.*\.rs$|tests\/fixtures\/)/;
// Files that configure every package's tooling: any change re-checks everything.
const FULL_ROOT_FILES = new Set([
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "turbo.json",
  ".oxlintrc.json",
  ".oxfmtrc.json",
  ".npmrc",
  ".nvmrc",
  ".node-version",
]);
const FULL_PREFIXES = [".husky/", "patches/"];
const RELEASE_INPUTS = [
  /^scripts\/(release|update-homebrew-cask|desktop-release-workflow)[^/]*$/,
  /^\.github\/workflows\/desktop-(linux-)?release\.yml$/,
  /^homebrew\//,
];
// Desktop files outside any test's import graph that still change every test:
// the vitest config, the setup file and what it loads, and the dependency set.
const DESKTOP_FULL_SUITE =
  /^packages\/desktop\/(vitest\.[^/]+|package\.json|src\/test-setup[^/]*\.tsx?|src\/test\/)/;
// packages/landing type-checks and tests the desktop shortcut registry.
const LANDING_READS_DESKTOP = /^packages\/desktop\/src\/(lib\/shortcuts|shared)\//;
// packages/tab-kit compiles the desktop UI components and Markdown parts, and
// derives its tokens.
const TAB_KIT_READS_DESKTOP =
  /^packages\/desktop\/src\/(components\/(ui\/|markdown\/(shared\/|highlight-cache\.tsx$)|pr-markdown\.ts$|dracula-highlight\.css$)|lib\/utils\.ts$|lib\/themes\/tokens\.ts$|theme-cadencr\.css$)/;
const MODULE_FILE = /\.(c|m)?[jt]sx?$|\.css$|\.json$/;
const PROVIDER_BOUNDARY_ROOTS = new RegExp(
  `^packages/(?:(?:service|host|${SERVICE_LAYERS.join("|")}|agent-api|acp|acp-runtime|process|claude-code|codex|opencode|[^/]+-sdk-rs)/(?:src/|Cargo\\.toml$)|desktop/src/)`,
);

// Must match scripts/complexity/source.py `production(file)`.
const COMPLEXITY_SOURCE_ROOT =
  /^(packages\/[^/]+\/(src|electron)|plugins\/providers\/[^/]+\/src)\//;
const COMPLEXITY_SOURCE_EXT = /\.(tsx?|rs)$/;
const COMPLEXITY_EXCLUDED =
  /\/(__tests__|tests?|fixtures|generated)\/|\.(test|spec|gen|d)\.tsx?$|\/(tests?(_\w+)?|\w+_tests?)\.rs$/;
const COMPLEXITY_TOOL_SCRIPT = /^scripts\/(check-complexity|complexity-[^/]+)\.mjs$/;

/** Whether `path` is a production source file measured by scripts/complexity. Pure. */
export function isComplexitySource(path) {
  return (
    COMPLEXITY_SOURCE_ROOT.test(path) &&
    COMPLEXITY_SOURCE_EXT.test(path) &&
    !COMPLEXITY_EXCLUDED.test(path)
  );
}

/** Whether `path` configures or implements the complexity check itself (excluding docs). Pure. */
export function isComplexityToolFile(path) {
  if (COMPLEXITY_TOOL_SCRIPT.test(path)) return true;
  return path.startsWith("scripts/complexity/") && !/\.mdx?$/.test(path);
}

// What a step may carry besides its label and command:
// - `lane`: steps of different lanes run side by side (scripts/pre-commit-run.mjs);
//   without one, a step waits for its turn in the main lane;
// - `inputs`: the rule (scripts/pre-commit-inputs.mjs) that says which files it reads.
//   The step is skipped when it already passed on the same ones;
// - `heavy`: it compiles the Rust workspace. The disk check guards these.
const STEP = {
  agentsMd: ["AGENTS.md matches .claude/rules", ["node", "scripts/build-agents-md.mjs", "--check"]],
  providerBoundaries: ["provider boundaries", ["pnpm", "run", "check:provider-boundaries"]],
  rootTests: [
    "root script tests",
    ["pnpm", "run", "test:scripts:repository"],
    { inputs: "repository" },
  ],
  providerPluginChecks: ["provider plugin static checks", ["pnpm", "run", "check:plugin:cursor"]],
  providerPluginTests: ["provider plugin tests", ["pnpm", "run", "test:plugin:cursor"]],
  themePluginTests: ["theme plugin checks", ["pnpm", "run", "test:plugin:themes"]],
  releaseTests: ["release script tests", ["pnpm", "run", "test:release-scripts"]],
  rustFormat: [
    "Rust format",
    ["pnpm", "--filter", "@cadencr/service", "run", "format:check"],
    { inputs: "rustSources" },
  ],
  rustFeatures: [
    "Cargo features",
    ["node", "scripts/check-cargo-features.mjs"],
    { inputs: "rustSources" },
  ],
  rustLint: [
    "Rust clippy",
    ["pnpm", "--filter", "@cadencr/service", "run", "lint"],
    { heavy: true, lane: "clippy", inputs: "rustSources" },
  ],
  rustTest: [
    "Rust tests",
    ["pnpm", "--filter", "@cadencr/service", "run", "test"],
    { heavy: true, lane: "rust tests", inputs: "rustTests" },
  ],
};
// The other groups of root script tests, each at the end of a lane it can share:
// the registry's builds the CLI, and Cargo runs one build at a time per target.
const PLUGIN_TESTS = [
  [
    "plugin publishing script tests",
    ["pnpm", "run", "test:scripts:publishing"],
    { lane: "clippy", inputs: "pluginPublishing" },
  ],
  [
    "registry tooling tests",
    ["pnpm", "run", "test:scripts:registry"],
    { lane: "rust tests", inputs: "registryTooling" },
  ],
];

// Every package of the Cargo workspace runs the Rust checks. Connectors under
// plugins/providers/ keep their finer rule (RUST_PLUGIN) above.
const RUST_PACKAGES = workspaceMembers(repoRoot)
  .filter((member) => member.startsWith("packages/"))
  .map((member) => `${member}/`);

const step = ([label, command, extra]) =>
  extra ? { label, command, ...extra } : { label, command };
const turbo = (tasks, filters) => [
  "pnpm",
  "turbo",
  "run",
  ...tasks,
  ...filters.map((name) => `--filter=${name}`),
  "--log-order=stream",
];

function complexityStep({ withTests = false, base = "HEAD" } = {}) {
  const command = ["node", "scripts/check-complexity.mjs", "--staged"];
  if (base) command.push("--base", base);
  command.push("--quiet");
  if (withTests) command.push("--with-tests");
  return {
    label: withTests ? "code complexity (with analyzer tests)" : "code complexity",
    command,
    preserveGitIndex: true,
  };
}

function isDocs(path) {
  if (path.startsWith("docs/") || path === "LICENSE") return true;
  if (path.startsWith(".claude/") || path.startsWith(".agents/")) return /\.mdx?$/.test(path);
  // Markdown inside a package's src/ is content (landing pages, embedded prompts).
  return /\.mdx?$/.test(path) && !/^packages\/[^/]+\/src\//.test(path);
}

/** Map one repository-relative path to the check areas it affects. */
export function classifyPath(path) {
  if (path.startsWith("plugins/providers/")) {
    // Rust connectors are Cargo workspace members: run the workspace Rust checks too.
    const areas = RUST_PLUGIN.test(path)
      ? ["other", "providerPlugins", "rust"]
      : ["other", "providerPlugins"];
    if (isComplexitySource(path)) areas.push("complexity");
    return areas;
  }
  const readByRust = isReadByRust(path) ? ["rust"] : [];
  if (path.startsWith("plugins/themes/")) return ["other", "themePlugins", ...readByRust];
  if (path.startsWith("plugins/")) {
    return ["other", "providerPlugins", "themePlugins", ...readByRust];
  }
  if (isDocs(path)) return readByRust.length > 0 ? ["docs", "other", "rust"] : ["docs"];
  if (FULL_ROOT_FILES.has(path) || FULL_PREFIXES.some((prefix) => path.startsWith(prefix))) {
    return ["full"];
  }
  const areas = ["other", ...readByRust];
  if (RUST_ROOT_FILES.has(path) || RUST_PACKAGES.some((member) => path.startsWith(member))) {
    areas.push("rust");
  }
  const jsPackage = path.match(/^packages\/(desktop|landing|brand|tab-sdk|tab-kit)\//)?.[1];
  if (jsPackage) areas.push(jsPackage);
  if (LANDING_READS_DESKTOP.test(path)) areas.push("landing");
  if (TAB_KIT_READS_DESKTOP.test(path)) areas.push("tab-kit");
  if (path.startsWith("packages/brand/src/")) areas.push("desktop", "landing");
  if (path in SERVICE_CONTRACTS) areas.push("desktop");
  if (RELEASE_INPUTS.some((pattern) => pattern.test(path))) areas.push("release");
  if (PROVIDER_BOUNDARY_ROOTS.test(path)) areas.push("boundaries");
  if (isComplexityToolFile(path)) areas.push("complexityTool");
  else if (isComplexitySource(path)) areas.push("complexity");
  return areas;
}

/** Files `vitest related` should trace, relative to packages/desktop. */
function desktopRelatedFiles(entries) {
  // A test may read its contract from the disk, which no import graph shows: name the test.
  const contractTests = entries.flatMap(({ path }) => SERVICE_CONTRACTS[path] ?? []);
  const traced = entries
    .filter(({ path, deleted }) => !deleted && MODULE_FILE.test(path))
    .flatMap(({ path }) => {
      if (/^packages\/desktop\/(src|electron)\//.test(path)) {
        return [path.slice("packages/desktop/".length)];
      }
      return path.startsWith("packages/brand/src/") ? [`../${path.slice("packages/".length)}`] : [];
    });
  return [...new Set([...traced, ...contractTests])];
}

function desktopTestSteps(entries) {
  if (entries.some(({ path }) => DESKTOP_FULL_SUITE.test(path))) {
    return [
      {
        label: "desktop tests (full suite)",
        command: turbo(["test"], [JS_PACKAGES.desktop]),
        lane: "js",
      },
    ];
  }
  const related = desktopRelatedFiles(entries);
  if (related.length === 0) return [];
  return [
    {
      label: `desktop tests related to ${related.length} staged file(s)`,
      command: [
        "pnpm",
        "--filter",
        JS_PACKAGES.desktop,
        "exec",
        "vitest",
        "related",
        "--run",
        "--passWithNoTests",
        ...related,
      ],
      lane: "js",
      inputs: "desktopTests",
      files: related,
    },
  ];
}

function fullPlan(reason, { complexityBase, fresh = false }) {
  return {
    mode: "full",
    fresh,
    reasons: [reason],
    steps: [
      step(STEP.agentsMd),
      step(STEP.providerBoundaries),
      complexityStep({ withTests: true, base: complexityBase }),
      step(STEP.rustFormat),
      step(STEP.rustFeatures),
      step(STEP.rootTests),
      step(STEP.releaseTests),
      step(STEP.themePluginTests),
      {
        label: "workspace checks",
        command: turbo(["format:check", "lint", "ts-check", "test", "knip"], NOT_RUST),
        lane: "js",
      },
      step(STEP.rustLint),
      step(STEP.rustTest),
      ...PLUGIN_TESTS.map(step),
    ],
  };
}

function describeAreas(entries) {
  const byArea = new Map();
  for (const { path } of entries) {
    for (const area of classifyPath(path)) {
      if (!byArea.has(area)) byArea.set(area, []);
      byArea.get(area).push(path);
    }
  }
  return byArea;
}

/**
 * Build the ordered check plan for a staged change set.
 * @param {{ path: string, deleted?: boolean }[]} entries staged paths (deleted ones still route)
 * @param {{ full?: boolean, complexityBase?: string | null }} [options]
 */
export function buildPrecommitPlan(entries, { full = false, complexityBase = "HEAD" } = {}) {
  // Asked for by name: repeat even the checks that passed before.
  if (full) return fullPlan("CADENCR_PRECOMMIT_FULL=1", { complexityBase, fresh: true });
  const byArea = describeAreas(entries);
  const reasons = [...byArea].map(([area, paths]) => {
    const more = paths.length > 1 ? ` (+${paths.length - 1} more)` : "";
    return `${area}: ${paths[0]}${more}`;
  });
  if (byArea.has("full")) {
    return fullPlan(`root tooling changed: ${byArea.get("full")[0]}`, { complexityBase });
  }

  const steps = [step(STEP.agentsMd)];
  if (!byArea.has("other")) return { mode: entries.length ? "docs" : "empty", reasons, steps };

  if (byArea.has("boundaries")) steps.push(step(STEP.providerBoundaries));
  if (byArea.has("complexityTool"))
    steps.push(complexityStep({ withTests: true, base: complexityBase }));
  else if (byArea.has("complexity")) steps.push(complexityStep({ base: complexityBase }));
  // Before the root script tests, which take longer: a format error stops the plan sooner.
  if (byArea.has("rust")) steps.push(step(STEP.rustFormat), step(STEP.rustFeatures));
  steps.push(step(STEP.rootTests));
  // Workspace Rust checks already cover the remaining Cursor connector.
  if (byArea.has("providerPlugins") && !byArea.has("rust")) {
    steps.push(step(STEP.providerPluginChecks), step(STEP.providerPluginTests));
  }
  if (byArea.has("themePlugins")) steps.push(step(STEP.themePluginTests));
  if (byArea.has("release")) steps.push(step(STEP.releaseTests));

  const jsAreas = ["desktop", "landing", "brand", "tab-sdk", "tab-kit"].filter((area) =>
    byArea.has(area),
  );
  if (jsAreas.length > 0) {
    const packages = jsAreas.map((area) => JS_PACKAGES[area]);
    steps.push({
      label: `format, lint, types, knip (${jsAreas.join(", ")})`,
      command: turbo(["format:check", "lint", "ts-check", "knip"], packages),
      lane: "js",
    });
    const otherTests = packages.filter((name) => name !== JS_PACKAGES.desktop);
    if (otherTests.length > 0) {
      steps.push({
        label: `tests (${otherTests.join(", ")})`,
        command: turbo(["test"], otherTests),
        lane: "js",
      });
    }
    if (byArea.has("desktop")) steps.push(...desktopTestSteps(entries));
  }
  if (byArea.has("rust")) steps.push(step(STEP.rustLint), step(STEP.rustTest));
  steps.push(...PLUGIN_TESTS.map(step));
  return { mode: "scoped", reasons, steps };
}

/** Parse `git diff --name-status -z`: alternating status and path fields. */
export function parseNameStatus(fields) {
  const entries = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    entries.push({ path: fields[index + 1], deleted: fields[index] === "D" });
  }
  return entries;
}
