import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useUiTranslation } from "@/lib/i18n/ui";
import { buildListings, type MarketplaceListing } from "@/lib/marketplace-listings";
import { isStandalone } from "@/lib/marketplace-plugin-listings";
import { lspCatalogQuery, lspInventoryQuery } from "./useLspMarketplace";
import { providerCatalogQuery, providerInventoryQuery } from "./useMarketplace";
import { tabCatalogQuery, tabInventoryQuery } from "./useTabMarketplace";
import { themeCatalogQuery } from "./useThemeMarketplace";
import { useManagedThemes } from "./useManagedThemes";

const BADGE_REFRESH_MS = 15 * 60_000;

/** False until the renderer first goes idle, so a badge never competes with boot. */
function useAfterIdle(): boolean {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (typeof requestIdleCallback === "function") {
      const handle = requestIdleCallback(() => setIdle(true), { timeout: 5_000 });
      return () => cancelIdleCallback(handle);
    }
    const timer = setTimeout(() => setIdle(true), 2_000);
    return () => clearTimeout(timer);
  }, []);
  return idle;
}

type Sources = Parameters<typeof buildListings>[0];

interface SourcesRead {
  sources: Sources;
  /**
   * What is installed, or the catalogs that say which parts make one plugin, are
   * still being read. Language servers aside: listing those is slow.
   */
  loading: boolean;
  /** Why some of what is installed could not be read. */
  error: Error | null;
  /** A catalog could not be had: the parts of its plugins are on their own. */
  catalogUnread: boolean;
}

/**
 * What the marketplace offers and what is installed, whatever the kind. Reads
 * the same cache entries as the marketplace page, so opening it costs no extra
 * request.
 */
function useListingSources(options: { enabled: boolean; refetchInterval?: number }): SourcesRead {
  const { enabled } = options;
  const providerCatalogRead = useQuery({ ...providerCatalogQuery, ...options });
  const providers = useQuery({ ...providerInventoryQuery, ...options });
  const themeCatalogRead = useQuery({ ...themeCatalogQuery, ...options });
  const themes = useManagedThemes();
  const tabCatalogRead = useQuery({ ...tabCatalogQuery, ...options });
  const tabs = useQuery({ ...tabInventoryQuery, ...options });
  const lspCatalogRead = useQuery({ ...lspCatalogQuery, ...options });
  // Listing language servers runs each one found on PATH, and any settings
  // change invalidates it: read it once, then follow whoever else refreshes it.
  const lsps = useQuery({
    ...lspInventoryQuery,
    enabled: (query) => enabled && query.state.data === undefined,
  });
  const providerCatalog = providerCatalogRead.data;
  const themeCatalog = themeCatalogRead.data;
  const tabCatalog = tabCatalogRead.data;
  const lspCatalog = lspCatalogRead.data;
  const catalogs = [providerCatalogRead, themeCatalogRead, tabCatalogRead, lspCatalogRead];
  const providerInventory = providers.data?.providers;
  const themeInventory = themes.data;
  const tabInventory = tabs.data;
  const lspInventory = lsps.data;
  const sources = useMemo(
    () => ({
      providerCatalog,
      providerInventory,
      themeCatalog,
      themeInventory,
      tabCatalog,
      tabInventory,
      lspCatalog,
      lspInventory,
    }),
    [
      providerCatalog,
      providerInventory,
      themeCatalog,
      themeInventory,
      tabCatalog,
      tabInventory,
      lspCatalog,
      lspInventory,
    ],
  );
  return {
    sources,
    loading: [providers, themes, tabs, ...catalogs].some(({ isPending }) => isPending),
    error: providers.error ?? themes.error ?? tabs.error ?? lsps.error ?? null,
    // Offline, the service answers without a catalog rather than with an error.
    catalogUnread: catalogs.some(({ isPending, data }) => !isPending && !data?.index),
  };
}

/**
 * How many installed plugins have a newer compatible version. Failures surface
 * on the marketplace page, never in the badge.
 */
export function useMarketplaceUpdateCount(): number {
  const enabled = useAfterIdle();
  const { sources } = useListingSources({ enabled, refetchInterval: BADGE_REFRESH_MS });
  return useMemo(
    // A plugin's members update with it: its one update is the one counted.
    () =>
      buildListings(sources).filter((listing) => listing.update && isStandalone(listing)).length,
    [sources],
  );
}

/** Everything installed from the marketplace and what the catalog says of it. */
export function useMarketplaceListings(
  tabSummaries: Sources["tabSummaries"],
): Omit<SourcesRead, "sources"> & { listings: MarketplaceListing[] } {
  const { t } = useUiTranslation();
  const { sources, ...read } = useListingSources({ enabled: true });
  const listings = useMemo(
    () => buildListings({ ...sources, tabSummaries }, t),
    [sources, tabSummaries, t],
  );
  return { listings, ...read };
}
