// Which files can change the result of a pre-commit check, or of the CI's Rust job. Pure.
//
// `scripts/passed-checks.mjs` (and `scripts/rust-job-key.mjs` in CI) skips a check
// that already passed on the same inputs, so each rule names what a check never
// reads: a file nobody thought of counts as an input, and the check runs again.
// The rules were established by running each suite with the files it excludes
// made unreadable; `rustJob`, never tested that way, keeps more than its job reads.
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { workspaceMembers } from "./cargo-workspace.mjs";
import { DESKTOP_ENV, SERVICE_ENV } from "./dev-env.mjs";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const RUST_CRATES = workspaceMembers(repoRoot).map((member) => `${member}/`);

const startsWithAny = (path, prefixes) => prefixes.some((prefix) => path.startsWith(prefix));

// Files outside the Cargo workspace that Rust code embeds or Rust tests read.
// scripts/pre-commit-inputs.test.mjs looks for others in the sources.
const READ_BY_RUST = [
  "docs/TELEMETRY.md",
  "packages/desktop/src/lib/visuals/visual-icons.ts",
  "packages/desktop/src/shared/fixtures/renderer-diagnostic.json",
  "plugins/lsp/native-recipes/",
  "plugins/themes/ember/theme.json",
  "tooling/marketplace-registry/",
];

// What starts the Rust checks decides their flags, environment and arguments.
const RUST_LAUNCHERS = [
  ".cargo/",
  "scripts/captured-process.mjs",
  "scripts/cargo-env.mjs",
  "scripts/check-cargo-features.mjs",
  "scripts/git-test-env.mjs",
  "scripts/rust-tests.mjs",
  "scripts/rust-tests/",
  "scripts/vendor-tab-packages.mjs",
];

/** Whether changing `path`, outside the Cargo workspace, can change the result of a Rust check. */
export const isReadByRust = (path) => startsWithAny(path, [...READ_BY_RUST, ...RUST_LAUNCHERS]);

const JS_PACKAGES = ["desktop", "landing", "brand", "tab-kit", "tab-sdk"].map(
  (name) => `packages/${name}/`,
);
const PROSE = [".agents/", ".claude/", "docs/", "homebrew/"];
const NEVER_READ_BY_RUST = [
  ...PROSE,
  ...JS_PACKAGES,
  ".github/",
  ".husky/",
  "examples/",
  "plugins/",
  "scripts/",
];
const JS_LOCKS = new Set(["package.json", "pnpm-lock.yaml", "turbo.json"]);
const isRootMarkdown = (path) => /^[^/]+\.md$/.test(path);

// The ports and token of one worktree: the debug service that Rust tests start
// loads its own, and Vitest gives the desktop's to the tests.
const LOCAL_SETTINGS = [SERVICE_ENV, DESKTOP_ENV];

function rustTests(path) {
  if (startsWithAny(path, RUST_CRATES) || isReadByRust(path)) return true;
  return !startsWithAny(path, NEVER_READ_BY_RUST) && !isRootMarkdown(path) && !JS_LOCKS.has(path);
}

// The desktop files packages/tab-kit compiles, with the compiler options beside
// them, and those its theme tokens are compared with. turbo.json lists the same
// ones; scripts/pre-commit-inputs.test.mjs follows the kit's imports to find others.
const TAB_KIT_SOURCES = [
  "components/ui/",
  "components/markdown/shared/",
  "components/markdown/highlight-cache.tsx",
  "components/diff/shared/",
  "components/pr-markdown.ts",
  "components/dracula-highlight.css",
  "lib/diff-render-diagnostics.ts",
  "lib/shortcuts/format.ts",
  "lib/shortcuts/scopes.ts",
  "lib/shortcuts/types.ts",
  "lib/themes/tokens.ts",
  "lib/utils.ts",
  "theme-cadencr.css",
].map((path) => `packages/desktop/src/${path}`);

/** Whether packages/tab-kit reads this file of the desktop. */
export const isReadByTabKit = (path) =>
  startsWithAny(path, [...TAB_KIT_SOURCES, "packages/desktop/tsconfig.json"]);

/**
 * The `rust` job of ci.yml: the Rust checks, plus the tab packages it builds,
 * the examples' backends, and the plugin release scripts it runs against the
 * CLI it compiled.
 */
function rustJob(path) {
  if (rustTests(path) || path === ".github/workflows/ci.yml") return true;
  // Its `pnpm install --frozen-lockfile` compares every manifest with the lockfile.
  if (isReadByTabKit(path) || /^packages\/[^/]+\/package\.json$/.test(path)) return true;
  const excluded = [
    ...["desktop", "landing", "brand"].map((name) => `packages/${name}/`),
    ...["bench/", "complexity/", "electron-qa", "trufflehog-"].map((name) => `scripts/${name}`),
  ];
  return (
    !startsWithAny(path, [...PROSE, ...excluded, ".github/", ".husky/"]) && !isRootMarkdown(path)
  );
}

/**
 * Files of the service that desktop tests compare with the app's side of a
 * contract, each with the test that reads it (relative to packages/desktop).
 * `@cadencr/desktop#test` in turbo.json lists the same files.
 */
export const SERVICE_CONTRACTS = {
  "packages/agents/src/orchestration_skills/prompts/ui_catalog.md":
    "src/lib/generative-ui/catalog-prompt-sync.test.ts",
  "packages/mcp/src/control/settings_docs/general.json": "src/lib/sidebar-settings-docs.test.ts",
  "packages/mcp/src/control/settings_docs/sidebar.json": "src/lib/sidebar-settings-docs.test.ts",
  "packages/service/tests/fixtures/browser-bridge-vector.json":
    "electron/main/browser-bridge-auth.test.ts",
};

function desktopTests(path) {
  if (path in SERVICE_CONTRACTS) return true;
  const excluded = [...PROSE, ...RUST_CRATES, ".github/", "examples/", "packages/landing/"];
  return !startsWithAny(path, [...excluded, "plugins/", "scripts/", "tooling/", "Cargo."]);
}

function pluginPublishing(path) {
  const excluded = [".agents/", "docs/", "examples/", "homebrew/", "packages/"];
  return !startsWithAny(path, excluded);
}

/** `name -> whether the check reads this path`; a step names its rule in `inputs`. */
export const CHECK_INPUTS = {
  repository: (path) => !LOCAL_SETTINGS.includes(path),
  // Format, clippy and the features guard run nothing that loads the settings.
  rustSources: (path) => rustTests(path) && !LOCAL_SETTINGS.includes(path),
  rustTests,
  rustJob,
  desktopTests,
  pluginPublishing,
  // The registry's tests run the CLI built from the Rust sources.
  registryTooling: (path) => pluginPublishing(path) || rustTests(path),
};
