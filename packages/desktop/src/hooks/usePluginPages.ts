import { usePluginTabList, type PluginTabSummary } from "@/api/generated";
import { pluginTabsAvailable } from "@/lib/plugin-tabs/availability";

/** A plugin that contributes a page (docs/CUSTOM_TABS.md §11). */
export type PluginPageSummary = PluginTabSummary & {
  page: NonNullable<PluginTabSummary["page"]>;
};

/** A page belongs to the whole workspace: it is on or off, never per project. */
export function isPage(summary: PluginTabSummary): summary is PluginPageSummary {
  return summary.page != null;
}

function pagesOf(summaries: PluginTabSummary[]): PluginPageSummary[] {
  return summaries
    .filter(isPage)
    .sort((a, b) => a.page.label.localeCompare(b.page.label) || a.id.localeCompare(b.id));
}

function openPagesOf(summaries: PluginTabSummary[]): PluginPageSummary[] {
  return pagesOf(summaries).filter(
    (summary) => summary.status === "valid" && summary.enablement.effective,
  );
}

const NO_PAGES: PluginPageSummary[] = [];

/** Every installed page, on or off. Kept current by `app/plugin_tab_changed`. */
export function usePluginPages() {
  return usePluginTabList(undefined, {
    query: {
      enabled: pluginTabsAvailable(),
      staleTime: Number.POSITIVE_INFINITY,
      select: pagesOf,
    },
  });
}

/** The pages the sidebar and the palette offer: valid, and turned on. */
export function useOpenablePluginPages(): PluginPageSummary[] {
  const { data } = usePluginTabList(undefined, {
    query: {
      enabled: pluginTabsAvailable(),
      staleTime: Number.POSITIVE_INFINITY,
      select: openPagesOf,
    },
  });
  return data ?? NO_PAGES;
}
