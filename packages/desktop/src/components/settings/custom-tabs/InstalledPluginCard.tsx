import { Package } from "lucide-react";
import { PluginTabIcon } from "@/components/plugin-tabs/PluginTabIcon";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { MarketplaceListing } from "@/lib/marketplace-listings";
import { MarketplaceActions } from "./AuthoringActions";
import { tabGlance } from "./custom-tab-model";
import type { TabControls } from "./CustomTabCard";
import { StatusBadge } from "./CustomTabStatusBadge";
import type { InstalledPart } from "./plugin-entries";
import { installedPartStatus, mostUrgent, tabPartStatus } from "./plugin-part-state";
import { pluginSummary } from "./plugin-parts";
import { PluginCard, type Disclosure } from "./PluginCard";
import { PlainPartRow, PluginPartList, TabPartRow } from "./PluginParts";
import { SetUpElsewhere } from "./SetUpElsewhere";

/** A plugin of several parts from the marketplace, its tabs and pages with their switches. */
export function InstalledPluginCard({
  plugin,
  parts,
  controls,
  disclosure,
  partDisclosure,
}: {
  plugin: MarketplaceListing;
  parts: readonly InstalledPart[];
  controls: TabControls;
  disclosure: Disclosure;
  partDisclosure: (partId: string) => Disclosure;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const statuses = parts.map(({ listing, tab }) =>
    tab ? tabPartStatus(tabGlance(tab, controls, t), t) : installedPartStatus(listing, t),
  );
  // A part that failed to install has no row of its own to say so.
  if (plugin.installed?.partial)
    statuses.push({
      tone: "waiting",
      label: t("marketplace.pluginBits.partlyInstalled", "Partly installed"),
      hint: null,
    });
  const status = mostUrgent(statuses);
  const icon = parts.find(({ tab }) => tab?.icon_svg)?.tab?.icon_svg;
  const kinds = parts.map(({ kind }) => kind);
  return (
    <PluginCard
      disclosure={disclosure}
      icon={icon ? <PluginTabIcon svg={icon} /> : <Package className="size-4" aria-hidden />}
      name={plugin.name}
      version={plugin.installed?.version}
      badges={status ? <StatusBadge tone={status.tone}>{status.label}</StatusBadge> : null}
      summary={pluginSummary(kinds, plugin.description || plugin.id, t)}
    >
      <PluginPartList>
        {parts.map(({ kind, listing, tab }) =>
          tab ? (
            <TabPartRow
              key={listing.key}
              tab={tab}
              controls={controls}
              disclosure={partDisclosure(tab.id)}
            />
          ) : (
            <PlainPartRow
              key={listing.key}
              kind={kind}
              id={listing.id}
              status={installedPartStatus(listing, t)}
              action={
                kind === "tab" || kind === "page" ? null : (
                  <SetUpElsewhere kind={kind} name={listing.name} />
                )
              }
            />
          ),
        )}
      </PluginPartList>
      <MarketplaceActions kind="plugin" id={plugin.id} />
    </PluginCard>
  );
}
