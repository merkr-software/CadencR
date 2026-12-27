import type { UiTranslator } from "@/lib/i18n/ui";
import { useMemo } from "react";
import { MarketplaceOperationError, marketplaceError } from "@/lib/marketplace";
import {
  downloadableUpdate,
  type MarketplaceListing,
  type PluginKind,
} from "@/lib/marketplace-listings";
import { isTabKind, versionProblem } from "@/lib/marketplace-listing-base";
import {
  installedPluginMembers,
  pagesToTurnOn,
  pluginMembers,
  pluginSteps,
} from "@/lib/marketplace-plugin-listings";
import { KINDS } from "./kinds";
import { useMarketplaceState } from "./MarketplaceContext";
import { useMarketplaceEnablement } from "./MarketplaceEnablement";

/** How a plugin member is named when a sequence stops on it. */
export function memberLabel(
  member: Pick<MarketplaceListing, "name" | "kind">,
  t: UiTranslator,
): string {
  return t("marketplace.pluginRun.memberLabel", "{{name}} ({{kind}})", {
    name: member.name,
    kind: KINDS[member.kind].label(t).toLowerCase(),
  });
}

export function pluginRunError(error: unknown, t: UiTranslator): string {
  return (
    marketplaceError(error, t) ??
    t("marketplace.pluginRun.unconfirmed", "The change was not confirmed.")
  );
}

type State = ReturnType<typeof useMarketplaceState>;

function releaseInstallable(plugin: MarketplaceListing, version: string): boolean {
  const release = plugin.versions.find((entry) => entry.version === version);
  return !!release && !versionProblem(release);
}

/**
 * The one kind branch: each kind's mutation, with its own catalog's signed
 * envelope. The awaited forms use `mutateAsync`, which settles even when the
 * page that started the sequence has unmounted (per-call `mutate` callbacks
 * would not fire then, and a plugin install would stall on its next member).
 */
function kindDispatch(
  providers: State["providers"],
  themes: State["themes"],
  tabs: State["tabs"],
  lsps: State["lsps"],
) {
  /** Install, or move an installed member to `version`. */
  const run = (
    listing: MarketplaceListing,
    version: string,
    mode: "mutate" | "mutateAsync",
    onSuccess?: () => void,
  ) => {
    const kind =
      listing.installed && !(listing.kind === "lsp" && !listing.installed.managed)
        ? "update"
        : "install";
    // The service installs from its own verified catalog; the request only
    // names a version, which the loaded catalog listed.
    if (listing.kind === "provider" && providers.catalogQuery.data?.index)
      return providers.mutation[mode]({ kind, id: listing.id, version });
    if (listing.kind === "theme" && themes.catalog.data?.index)
      return themes.mutation[mode]({ kind, id: listing.id, version });
    if (isTabKind(listing.kind) && tabs.catalog.data?.index)
      return tabs.mutation[mode]({ kind, id: listing.id, version }, { onSuccess });
    if (listing.kind === "lsp" && lsps.catalog.data?.index)
      return lsps.mutation[mode]({ kind, id: listing.id, version });
    throw new MarketplaceOperationError((t) =>
      t(
        "marketplace.pluginRun.signedCatalogRequired",
        "A current signed catalog is required to install.",
      ),
    );
  };
  /** Resolves once the backend confirmed and the kind's state was reloaded. */
  const sendAsync = async (listing: MarketplaceListing, version: string) => {
    await run(listing, version, "mutateAsync");
  };
  const removeAsync = async (listing: MarketplaceListing) => {
    if (listing.kind === "provider")
      await providers.mutation.mutateAsync({ kind: "remove", id: listing.id });
    else if (isTabKind(listing.kind))
      await tabs.mutation.mutateAsync({ kind: "remove", id: listing.id });
    // The confirmation dialog said selections fall back to a built-in theme.
    else if (listing.kind === "theme")
      await themes.mutation.mutateAsync({ kind: "remove", id: listing.id, confirmFallback: true });
    else if (listing.kind === "lsp")
      await lsps.mutation.mutateAsync({ kind: "remove", id: listing.id });
    else
      throw new MarketplaceOperationError((t) =>
        t("marketplace.pluginRun.removeEachMember", "A plugin is removed member by member."),
      );
  };
  return {
    send: (listing: MarketplaceListing, version: string, onSuccess?: () => void) =>
      void run(listing, version, "mutate", onSuccess),
    sendAsync,
    removeAsync,
  };
}

function pluginInstaller(
  sendAsync: (listing: MarketplaceListing, version: string) => Promise<void>,
  listingsByKey: State["listingsByKey"],
  setPluginRun: State["setPluginRun"],
) {
  /**
   * Every member `version` still needs, one at a time in catalog order. Stops
   * at the first failure, kept (by member) in the run state the page shows;
   * resolves with that failure, or null once every member is in.
   */
  return async (
    plugin: MarketplaceListing,
    version: string,
  ): Promise<MarketplaceOperationError | null> => {
    const steps = pluginSteps(pluginMembers(plugin, version, listingsByKey), version);
    for (const [index, step] of steps.entries()) {
      const member = step.listing;
      const namedMember = member ?? { name: step.ref.id, kind: step.ref.kind };
      setPluginRun({
        key: plugin.key,
        status: "running",
        member: namedMember,
        step: index + 1,
        total: steps.length,
      });
      try {
        if (!member)
          throw new MarketplaceOperationError((t) =>
            t("marketplace.pluginRun.memberMissing", "{{id}} is not in the loaded catalog.", {
              id: step.ref.id,
            }),
          );
        await sendAsync(member, version);
      } catch (error) {
        setPluginRun({ key: plugin.key, status: "failed", member: namedMember, error });
        return new MarketplaceOperationError((t) =>
          t(
            "marketplace.pluginRun.updateStopped",
            "{{plugin}} stopped at {{member}}: {{message}}",
            {
              plugin: plugin.name,
              member: memberLabel(namedMember, t),
              message: pluginRunError(error, t),
            },
          ),
        );
      }
    }
    setPluginRun(null);
    return null;
  };
}

/**
 * Each pending update in turn, at its exact recommended version. Rejects on the
 * first failure so the caller can say why the queue stopped. The pages the
 * finished ones brought ask for their consent at the end.
 */
function queueUpdater({
  sendAsync,
  installPlugin,
  listingsByKey,
  turnOnInstalled,
}: {
  sendAsync: (listing: MarketplaceListing, version: string) => Promise<void>;
  installPlugin: ReturnType<typeof pluginInstaller>;
  listingsByKey: State["listingsByKey"];
  turnOnInstalled: (pageIds: string[]) => void;
}) {
  return async (queue: MarketplaceListing[]): Promise<void> => {
    const pages: string[] = [];
    try {
      for (const listing of queue) {
        const version = downloadableUpdate(listing);
        if (!version) continue;
        if (listing.kind !== "plugin") await sendAsync(listing, version);
        // A release that cannot install whole here is never walked member by member.
        else if (!releaseInstallable(listing, version)) continue;
        else {
          const added = pagesToTurnOn(listing, version, listingsByKey);
          const failure = await installPlugin(listing, version);
          if (failure) throw failure;
          pages.push(...added);
        }
      }
    } finally {
      turnOnInstalled(pages);
    }
  };
}

/**
 * Install/update dispatch for every kind. Every request carries the exact
 * version and the untouched signed envelope; nothing changes on screen until
 * the backend confirms (inventories are refetched by the kind's own hook).
 * A plugin is its members, each sent in turn through its own kind's mutation.
 */
export function usePluginActions() {
  const {
    providers,
    lsps,
    themes,
    tabs,
    catalogUsable,
    listings,
    listingsByKey,
    pluginRun,
    setPluginRun,
  } = useMarketplaceState();
  const { turnOnInstalled } = useMarketplaceEnablement();
  return useMemo(() => {
    const providerReady =
      catalogUsable.provider &&
      !!providers.inventoryQuery.data &&
      !providers.inventoryQuery.isError &&
      providers.inventoryQuery.data.trust.status === "configured";
    const tabsReady = catalogUsable.tab && tabs.inventory.isSuccess;
    const kindReady: Record<PluginKind, boolean> = {
      provider: providerReady,
      lsp: catalogUsable.lsp && lsps.inventory.isSuccess,
      theme: catalogUsable.theme && themes.inventory.isSuccess,
      tab: tabsReady,
      page: tabsReady,
    };
    const mutations = {
      provider: providers.mutation,
      theme: themes.mutation,
      tab: tabs.mutation,
      page: tabs.mutation,
      lsp: lsps.mutation,
    };
    const kindsOf = (listing: MarketplaceListing): PluginKind[] =>
      listing.kind === "plugin" ? listing.contributes : [listing.kind];

    const { send, sendAsync, removeAsync } = kindDispatch(providers, themes, tabs, lsps);
    const installPlugin = pluginInstaller(sendAsync, listingsByKey, setPluginRun);

    return {
      /** Whether every kind this listing touches can install or update right now. */
      canInstall: (listing: MarketplaceListing) =>
        listing.inCatalog && kindsOf(listing).every((kind) => kindReady[kind]),
      /** A change for one of this listing's kinds is in flight (one at a time per kind). */
      busy: (listing: MarketplaceListing) =>
        pluginRun?.status === "running" ||
        kindsOf(listing).some((kind) => mutations[kind].isPending),
      /** A change for this exact plugin is in flight. */
      pending: (listing: MarketplaceListing) => {
        if (listing.kind === "plugin")
          return pluginRun?.status === "running" && pluginRun.key === listing.key;
        const mutation = mutations[listing.kind];
        return mutation.isPending && mutation.variables?.id === listing.id;
      },
      /**
       * Fire and forget: a kind's failure shows in the activity panel, a
       * plugin's in its run state (which member stopped it, and why). The
       * pages it brings then ask for their consent, unless the marketplace
       * was left meanwhile: they wait there with their switch off.
       */
      install: (listing: MarketplaceListing, version: string) => {
        const pages = pagesToTurnOn(listing, version, listingsByKey);
        if (listing.kind === "plugin")
          void installPlugin(listing, version).then((failure) => {
            if (!failure) turnOnInstalled(pages);
          });
        else send(listing, version, () => turnOnInstalled(pages));
      },
      /** Removes one member; rejects with the service's error. */
      remove: removeAsync,
      /** Removes every installed member of a plugin in turn, stopping at the first failure. */
      removePlugin: async (plugin: MarketplaceListing) => {
        for (const member of installedPluginMembers(plugin, listings)) {
          try {
            await removeAsync(member);
          } catch (error) {
            throw new MarketplaceOperationError((t) =>
              t("marketplace.pluginRun.removeStopped", "{{member}}: {{message}}", {
                member: memberLabel(member, t),
                message:
                  marketplaceError(error, t) ??
                  t("marketplace.pluginRun.notRemoved", "not removed"),
              }),
            );
          }
        }
      },
      updateAll: queueUpdater({ sendAsync, installPlugin, listingsByKey, turnOnInstalled }),
    };
  }, [
    providers,
    themes,
    tabs,
    lsps,
    catalogUsable,
    listings,
    listingsByKey,
    pluginRun,
    setPluginRun,
    turnOnInstalled,
  ]);
}
