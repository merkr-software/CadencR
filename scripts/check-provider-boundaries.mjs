import { readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { PROVIDER_ASSEMBLY, readProviderManifest } from "./provider-boundary-manifest.mjs";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SCAN_ROOTS = [
  "packages/service/src",
  "packages/base/src",
  "packages/git/src",
  "packages/agents/src",
  "packages/projects/src",
  "packages/conversations/src",
  "packages/mesh/src",
  "packages/agent-api/src",
  "packages/desktop/src",
];

const STATIC_ALLOWED_PREFIXES = [
  // The provider table, and the services the host lends each adapter.
  `${dirname(PROVIDER_ASSEMBLY)}/`,
  "packages/agents/src/providers/registry/builtin_metadata.rs",
  // Import adapters translate provider-owned history into neutral records.
  "packages/agents/src/imports/",
  "packages/conversations/src/usage_stats/history_import/",
  // The desktop has one reviewed built-in metadata table until the deferred UI phase.
  "packages/desktop/src/lib/providers.ts",
  "packages/desktop/src/components/settings/ProvidersSection.tsx",
];

// `path:providerId` pairs where a built-in id is an unrelated domain term
// (for example a CSS or pagination "cursor" while Cursor was a built-in).
const ALLOWED_EXACT = new Map([]);

// Existing named-provider imports that still own behavior tracked by Phase 5.
// New files cannot join this list accidentally; every entry is a review point.
const LEGACY_NAMED_DEPENDENCY_FILES = new Set([
  "packages/service/src/api/mod.rs",
  "packages/service/src/api/openapi.rs",
  "packages/service/src/main.rs",
  // OpenCode agent modes still use their legacy wire codec from shared mode parsing.
  "packages/agents/src/permission_modes.rs",
  "packages/conversations/src/ws_session/routes.rs",
  "packages/conversations/src/ws_session/handler/commands.rs",
  "packages/conversations/src/ws_session/handler/session_compact.rs",
  "packages/conversations/src/ws_session/handler/session_control/mode.rs",
  "packages/conversations/src/ws_session/handler/session_control/provider.rs",
  "packages/conversations/src/ws_session/handler/session_init.rs",
]);

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

function isTestOrGenerated(path) {
  return (
    /(?:^|\/)(?:tests?|__tests__)(?:\/|$)/.test(path) ||
    /\.(?:test|spec)\.[^.]+$/.test(path) ||
    /_tests\.rs$/.test(path) ||
    // Fixtures the tests of other crates share (feature `test-support`).
    /\/test_support\.rs$/.test(path) ||
    path === "packages/desktop/src/api/generated/index.ts" ||
    path.endsWith("routeTree.gen.ts")
  );
}

function braceDelta(line) {
  let delta = 0;
  let quote = null;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const next = line[index + 1];
    if (!quote && char === "/" && next === "/") break;
    if (quote) {
      if (char === "\\") index += 1;
      else if (char === quote) quote = null;
      continue;
    }
    // Rust lifetimes (`&'static`) are much more common than brace-containing
    // character literals, so only mask string delimiters here.
    if (char === '"' || char === "`") quote = char;
    else if (char === "{") delta += 1;
    else if (char === "}") delta -= 1;
  }
  return delta;
}

/// Omit Rust items gated by `#[cfg(test)]` without ignoring production items
/// that follow an early `#[cfg(test)] mod fixture;` declaration.
export function productionLines(source, extension) {
  const lines = source.split("\n");
  if (extension !== ".rs") return lines.map((text, index) => ({ text, line: index + 1 }));
  const kept = [];
  let pendingTestItem = false;
  let skippedDepth = null;
  for (let index = 0; index < lines.length; index += 1) {
    const text = lines[index];
    if (skippedDepth !== null) {
      skippedDepth += braceDelta(text);
      if (skippedDepth <= 0) skippedDepth = null;
      continue;
    }
    if (/^\s*#\[cfg\(test\)\]\s*$/.test(text)) {
      pendingTestItem = true;
      continue;
    }
    if (pendingTestItem) {
      if (/^\s*#\[/.test(text) || /^\s*$/.test(text)) continue;
      const delta = braceDelta(text);
      if (delta > 0) skippedDepth = delta;
      pendingTestItem = false;
      continue;
    }
    kept.push({ text, line: index + 1 });
  }
  return kept;
}

export function stringLiterals(line, extension) {
  const values = [];
  let quote = null;
  let value = "";
  const delimiters = extension === ".rs" ? new Set(['"']) : new Set(['"', "'", "`"]);
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const next = line[index + 1];
    if (!quote && char === "/" && next === "/") break;
    if (!quote && delimiters.has(char)) {
      quote = char;
      value = "";
      continue;
    }
    if (!quote) continue;
    if (char === "\\") {
      value += next ?? "";
      index += 1;
    } else if (char === quote) {
      values.push(value);
      quote = null;
    } else {
      value += char;
    }
  }
  return values;
}

// Rust log filters and diagnostics can name crates without importing them.
// Check literal provider IDs separately, even on lines containing imports.
function rustCode(line) {
  return line.replace(/"(?:\\.|[^"\\])*"|\/\/.*/g, " ");
}

function escapeRegex(value) {
  return value.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&");
}

function dynamicAllowedPrefixes(modules) {
  return modules.map((module) => `packages/agents/src/${module}/`);
}

function allowed(path, providerId, allowedPrefixes) {
  return (
    allowedPrefixes.some((prefix) => path === prefix || path.startsWith(prefix)) ||
    ALLOWED_EXACT.has(`${path}:${providerId}`)
  );
}

function allowedNamedDependency(path, allowedPrefixes) {
  return (
    allowedPrefixes.some(
      (prefix) =>
        /^packages\/(?:service|agents|conversations)\//.test(prefix) &&
        (path === prefix || path.startsWith(prefix)),
    ) || LEGACY_NAMED_DEPENDENCY_FILES.has(path)
  );
}

export function providerBoundaryManifest(root = ROOT) {
  return readProviderManifest(root);
}

function sourceWithLineMap(lines) {
  let source = "";
  const offsets = [];
  for (const item of lines) {
    offsets.push({ offset: source.length, line: item.line });
    source += `${rustCode(item.text)}\n`;
  }
  return { source, offsets };
}

function originalLine(offsets, index) {
  let line = offsets[0]?.line ?? 1;
  for (const entry of offsets) {
    if (entry.offset > index) break;
    line = entry.line;
  }
  return line;
}

/// The agents domain, by its crate name, from inside its crate, or as the host re-exports it.
const AGENTS_PATH = "(?:crate::domain::agents|cadencr_agents|crate)";

function namedDependencies(lines, modules, crateNames) {
  const { source, offsets } = sourceWithLineMap(lines);
  const dependencies = [];
  const direct = new RegExp(
    `\\b${AGENTS_PATH}::(${modules.map(escapeRegex).join("|")})\\b`,
    "g",
  );
  for (const match of source.matchAll(direct)) {
    dependencies.push({ providerId: match[1], line: originalLine(offsets, match.index) });
  }
  const relative = new RegExp(
    `\\b(?:(?:super|self)::)+(${modules.map(escapeRegex).join("|")})\\b`,
    "g",
  );
  for (const match of source.matchAll(relative)) {
    dependencies.push({ providerId: match[1], line: originalLine(offsets, match.index) });
  }
  for (const match of source.matchAll(
    new RegExp(`\\b${AGENTS_PATH}::\\{([\\s\\S]*?)\\}`, "g"),
  )) {
    for (const module of modules) {
      const moduleMatch = new RegExp(`\\b${escapeRegex(module)}\\b`).exec(match[1]);
      if (moduleMatch) {
        const index = match.index + match[0].indexOf(match[1]) + moduleMatch.index;
        dependencies.push({ providerId: module, line: originalLine(offsets, index) });
      }
    }
  }
  if (crateNames.length > 0) {
    const cratePattern = new RegExp(`\\b(${crateNames.map(escapeRegex).join("|")})\\b`, "g");
    for (const match of source.matchAll(cratePattern)) {
      dependencies.push({ providerId: match[1], line: originalLine(offsets, match.index) });
    }
  }
  return dependencies;
}

export function scanProviderBoundaries(root = ROOT) {
  const violations = [];
  const manifest = providerBoundaryManifest(root);
  const providerIds = new Set(manifest.ids);
  const allowedPrefixes = [...dynamicAllowedPrefixes(manifest.modules), ...STATIC_ALLOWED_PREFIXES];

  const adapters = manifest.adapters.map((entry) => entry.crate);
  const named = [...adapters, ...manifest.sdk.map((entry) => entry.crate)];
  const host = [
    "cadencr_service",
    "cadencr_host",
    "cadencr_base",
    "cadencr_git",
    "cadencr_agents",
    "cadencr_projects",
    "cadencr_conversations",
    "cadencr_mesh",
  ];
  const acp = ["cadencr_acp", "cadencr_acp_runtime"];
  const above = ["cadencr_service", "cadencr_host", "cadencr_mesh"];
  const rules = SCAN_ROOTS.map((src) => {
    if (src === "packages/service/src") return { src, forbidden: named };
    // Each domain uses the crates below it, and nothing else of the service.
    if (src === "packages/agents/src") {
      return { src, forbidden: [...named, ...above, "cadencr_conversations", "cadencr_projects", "cadencr_acp_runtime"] };
    }
    if (src === "packages/projects/src") {
      return { src, forbidden: [...named, ...above, "cadencr_conversations", ...acp] };
    }
    if (src === "packages/conversations/src") {
      return { src, forbidden: [...named, ...above, ...acp] };
    }
    if (src === "packages/mesh/src") {
      return { src, forbidden: [...named, "cadencr_service", "cadencr_host", ...acp] };
    }
    const service = src === "packages/git/src" ? host.filter((name) => name !== "cadencr_base") : host;
    return { src, forbidden: [...named, ...service, ...acp] };
  });
  for (const shared of manifest.shared) {
    rules.push({ ...shared, checkIds: true, forbidden: [...host, ...named] });
  }
  for (const adapter of manifest.adapters) {
    const forbiddenAcp = adapter.crate === "cadencr_opencode" ? ["cadencr_acp_runtime"] : acp;
    rules.push({ ...adapter, forbidden: [...host, ...forbiddenAcp] });
  }
  for (const sdk of manifest.sdk) {
    rules.push({ ...sdk, forbidden: [...host, ...adapters, "cadencr_agent_api", ...acp] });
  }

  for (const { src: scanRoot, manifest: cargo, dependencies, forbidden, checkIds } of rules) {
    for (const name of dependencies ?? []) {
      if (forbidden.includes(name.replaceAll("-", "_"))) {
        violations.push({
          path: cargo,
          line: 1,
          providerId: name,
          source: `forbidden dependency on ${name}`,
          kind: "dependency",
        });
      }
    }
    const absoluteRoot = join(root, scanRoot);
    for (const absolutePath of walk(absoluteRoot)) {
      const path = relative(root, absolutePath).split(sep).join("/");
      const extension = extname(path);
      if (![".rs", ".ts", ".tsx"].includes(extension) || isTestOrGenerated(path)) continue;
      const source = readFileSync(absolutePath, "utf8");
      const lines = productionLines(source, extension);
      if (!cargo || checkIds) {
        for (const { text, line } of lines) {
          for (const providerId of stringLiterals(text, extension)) {
            if (providerIds.has(providerId) && !allowed(path, providerId, allowedPrefixes)) {
              violations.push({ path, line, providerId, source: text.trim() });
            }
          }
        }
      }
      if (scanRoot !== "packages/desktop/src" && !allowedNamedDependency(path, allowedPrefixes)) {
        for (const dependency of namedDependencies(lines, manifest.modules, forbidden)) {
          const text = lines.find(({ line }) => line === dependency.line)?.text ?? "";
          violations.push({
            path,
            line: dependency.line,
            providerId: dependency.providerId,
            source: text.trim(),
            kind: "dependency",
          });
        }
      }
    }
  }

  return violations;
}

export function formatViolations(violations) {
  return violations
    .map(({ path, line, providerId, source, kind }) =>
      kind === "dependency"
        ? `${path}:${line}: named provider dependency ${JSON.stringify(providerId)} outside an approved boundary\n  ${source}`
        : `${path}:${line}: hardcoded provider id ${JSON.stringify(providerId)} outside an approved boundary\n  ${source}`,
    )
    .join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const violations = scanProviderBoundaries();
  if (violations.length > 0) {
    console.error(formatViolations(violations));
    console.error(
      "Move provider behavior into its adapter/registry metadata, or add a narrowly reviewed non-provider false-positive exception.",
    );
    process.exitCode = 1;
  } else {
    console.log("Provider boundary scan passed.");
  }
}
