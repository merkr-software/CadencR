import type {
  PluginBundleSummary,
  PluginMemberKind,
  PluginTabSummary,
  Project,
  ProjectAuthoringTarget,
  UserTheme,
} from "@/api/generated";
import type { MarketplaceListing } from "@/lib/marketplace-listings";
import { installedPluginMembers } from "@/lib/marketplace-plugin-listings";
import { userThemeLabel } from "@/lib/themes/user-theme";

/**
 * Settings → Plugins shows one card per plugin, whatever it adds. A tab or a
 * page on its own is its own card; a plugin of several parts holds theirs.
 */
export type PluginEntry = { key: string; name: string } & (
  | { type: "tab"; tab: PluginTabSummary }
  | { type: "local"; bundle: PluginBundleSummary; tabs: PluginTabSummary[] }
  | { type: "installed"; plugin: MarketplaceListing; parts: InstalledPart[] }
  /** Set up on another settings page: here it is only named, with the way there. */
  | { type: "theme"; theme: UserTheme }
  | { type: "provider"; project: Project }
  | { type: "single"; listing: MarketplaceListing }
);

export interface InstalledPart {
  kind: PluginMemberKind;
  listing: MarketplaceListing;
  /** What a tab or a page is allowed to do and where it is on. */
  tab?: PluginTabSummary;
}

const PROVIDER_TARGET: ProjectAuthoringTarget = "provider";
/** What the service puts before the provider's own name (`development/workspace.rs`). */
const PROVIDER_PROJECT_PREFIX = /^Provider: /;

function sortedByName(entries: PluginEntry[]): PluginEntry[] {
  return entries.toSorted((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}

function tabEntry(tab: PluginTabSummary): PluginEntry {
  return { type: "tab", key: `tab:${tab.id}`, name: tab.name, tab };
}

/** The plugins built on this computer. A part is only listed by its plugin. */
export function localEntries({
  tabs,
  bundles,
  themes,
  projects,
}: {
  tabs: readonly PluginTabSummary[];
  bundles: readonly PluginBundleSummary[];
  themes: readonly UserTheme[];
  projects: readonly Project[];
}): PluginEntry[] {
  const local = tabs.filter((tab) => !tab.managed);
  const known = new Set(bundles.map((bundle) => bundle.id));
  // A part whose plugin is not listed (it is loading, or gone) keeps a card.
  const alone = ({ bundle_id }: { bundle_id?: string | null }) =>
    !bundle_id || !known.has(bundle_id);
  return sortedByName([
    ...bundles.map((bundle): PluginEntry => ({
      type: "local",
      key: `local:${bundle.id}`,
      name: bundle.name,
      bundle,
      tabs: local.filter((tab) => tab.bundle_id === bundle.id),
    })),
    ...local.filter(alone).map(tabEntry),
    ...themes.filter(alone).map((theme): PluginEntry => ({
      type: "theme",
      key: `theme:${theme.id}`,
      name: userThemeLabel(theme),
      theme,
    })),
    ...projects.flatMap((project): PluginEntry[] =>
      project.authoring_target === PROVIDER_TARGET
        ? [
            {
              type: "provider",
              key: `provider:${project.id}`,
              name: project.name.replace(PROVIDER_PROJECT_PREFIX, ""),
              project,
            },
          ]
        : [],
    ),
  ]);
}

const PART_ORDER: PluginMemberKind[] = ["tab", "page", "provider", "theme", "lsp"];

/** The plugins installed from the marketplace, their parts grouped by the signed catalog. */
export function installedEntries(
  tabs: readonly PluginTabSummary[],
  listings: MarketplaceListing[],
): PluginEntry[] {
  const managed = new Map(tabs.filter((tab) => tab.managed).map((tab) => [tab.id, tab]));
  const partOf = (listing: MarketplaceListing): InstalledPart[] => {
    const { kind, id } = listing;
    if (kind === "plugin") return [];
    const tab = kind === "tab" || kind === "page" ? managed.get(id) : undefined;
    return [{ kind, listing, tab }];
  };
  const plugins = listings
    .filter((listing) => listing.kind === "plugin" && listing.installed)
    .map((plugin): Extract<PluginEntry, { type: "installed" }> => ({
      type: "installed",
      key: plugin.key,
      name: plugin.name,
      plugin,
      parts: installedPluginMembers(plugin, listings)
        .flatMap(partOf)
        .toSorted((a, b) => PART_ORDER.indexOf(a.kind) - PART_ORDER.indexOf(b.kind)),
    }));
  const grouped = new Set(plugins.flatMap(({ parts }) => parts.map(({ listing }) => listing.key)));
  const inPlugin = new Set(
    plugins.flatMap(({ parts }) => parts.flatMap(({ tab }) => tab?.id ?? [])),
  );
  const singles = listings.filter(
    ({ key, kind, installed }) =>
      installed &&
      !grouped.has(key) &&
      (kind === "provider" || kind === "theme" || (kind === "lsp" && installed.managed)),
  );
  return sortedByName([
    ...plugins,
    // From the tabs themselves: they are listed even when the catalog is not.
    ...[...managed.values()].filter((tab) => !inPlugin.has(tab.id)).map(tabEntry),
    ...singles.map((listing): PluginEntry => ({
      type: "single",
      key: listing.key,
      name: listing.name,
      listing,
    })),
  ]);
}
