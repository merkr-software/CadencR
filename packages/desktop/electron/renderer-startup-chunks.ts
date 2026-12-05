import { realpathSync } from "node:fs";
import { normalizePath, type Rolldown } from "vite";

type ModuleInfo = Rolldown.ModuleInfo;

interface StartupSplit {
  /** Modules both pages run on a cold load. */
  shared: Set<string>;
  /** Modules only the app page can ever run. */
  appOnly: Set<string>;
}

const staticImports = (info: ModuleInfo): readonly string[] => info.importedIds;
const allImports = (info: ModuleInfo): readonly string[] => [
  ...info.importedIds,
  ...info.dynamicallyImportedIds,
];

/** Modules reachable from `start` along the edges `follow` returns. */
function reachable(
  ctx: Rolldown.ChunkingContext,
  start: Iterable<string>,
  follow: (info: ModuleInfo) => readonly string[],
): Set<string> {
  const seen = new Set<string>();
  const queue = [...start];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (seen.has(id)) continue;
    const info = ctx.getModuleInfo(id);
    if (!info) continue;
    seen.add(id);
    queue.push(...follow(info));
  }
  return seen;
}

function splitStartup(
  ctx: Rolldown.ChunkingContext,
  appEntry: string,
  otherEntry: string,
): StartupSplit {
  for (const entry of [appEntry, otherEntry]) {
    // Without its entry, a group would capture nothing and the split come back silently.
    if (!ctx.getModuleInfo(entry)) throw new Error(`Renderer entry ${entry} is not in the build.`);
  }
  const app = reachable(ctx, [appEntry], staticImports);
  const otherStartup = reachable(ctx, [otherEntry], staticImports);
  const otherEver = reachable(ctx, [otherEntry], allImports);
  const shared = new Set([...app].filter((id) => otherStartup.has(id)));
  // The other page may load these lazily. Neither they nor their importers
  // (whose chunk would pull them in) may join the app's entry chunk, or that
  // page would run the app's entry when it loads them.
  const lazyForOther = [...app].filter((id) => otherEver.has(id) && !otherStartup.has(id));
  const unsafe = reachable(ctx, lazyForOther, (info) => info.importers.filter((id) => app.has(id)));
  const appOnly = new Set([...app].filter((id) => !otherEver.has(id) && !unsafe.has(id)));
  return { shared, appOnly };
}

/**
 * Chunk groups that keep each HTML page's startup in a few chunks, as Rollup
 * did: its entry chunk, the chunk shared with the other page, the runtime.
 *
 * Rolldown moves modules that a page imports statically and lazy routes also
 * import into common chunks of their own. A cold load of the app fetched 93
 * scripts (38 under 2 KB) instead of 3, each one a request over the remote
 * listener's HTTP/1.1. The first group holds what both pages run at startup;
 * the second holds the rest of the app's startup graph, which Rolldown then
 * merges into the app's entry chunk. The second page keeps its own modules.
 */
export function startupChunkGroups(
  appEntryPath: string,
  otherEntryPath: string,
): Rolldown.CodeSplittingGroup[] {
  // Module ids are real, `/`-separated paths.
  const appEntry = normalizePath(realpathSync(appEntryPath));
  const otherEntry = normalizePath(realpathSync(otherEntryPath));
  // Rolldown passes one context per chunking pass; each pass walks the graph once.
  const splits = new WeakMap<Rolldown.ChunkingContext, StartupSplit>();
  const split = (ctx: Rolldown.ChunkingContext): StartupSplit => {
    let result = splits.get(ctx);
    if (!result) {
      result = splitStartup(ctx, appEntry, otherEntry);
      splits.set(ctx, result);
    }
    return result;
  };
  // `startup-shared` must take its modules first: groups also capture the
  // dependencies of their modules, so `startup-app` would otherwise pull the
  // shared ones into the app's entry chunk, which the other page then loads.
  return [
    {
      debugName: "startup-shared",
      name: (id, ctx) => (split(ctx).shared.has(id) ? "startup-shared" : null),
      priority: 2,
    },
    {
      debugName: "startup-app",
      name: (id, ctx) => (split(ctx).appOnly.has(id) ? "startup-app" : null),
      priority: 1,
    },
  ];
}
