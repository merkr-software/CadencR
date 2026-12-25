import { Code2, Palette, Plug } from "lucide-react";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { MarketplaceListing } from "@/lib/marketplace-listings";
import { CustomTabCard, type TabControls } from "./CustomTabCard";
import { StatusBadge } from "./CustomTabStatusBadge";
import { InstalledPluginCard } from "./InstalledPluginCard";
import { LocalPluginCard } from "./LocalPluginCard";
import type { PluginEntry } from "./plugin-entries";
import { installedPartStatus } from "./plugin-part-state";
import { pluginSummary } from "./plugin-parts";
import { OpenProjectButton } from "./OpenProjectButton";
import { PlainPluginCard, type Disclosure } from "./PluginCard";
import { SetUpElsewhere, type ElsewhereKind } from "./SetUpElsewhere";
import type { OpenAuthoringProject } from "./useOpenCustomTabProject";

export interface PluginPageControls extends TabControls {
  /** The projects of plugins of several parts; `opener` is for a tab or a page alone. */
  pluginOpener: OpenAuthoringProject;
}

/** One plugin, on the card its kind calls for. */
export function PluginEntryCard({
  entry,
  controls,
  disclosureOf,
  alone,
}: {
  entry: PluginEntry;
  controls: PluginPageControls;
  disclosureOf: (key: string, openAtFirst: boolean) => Disclosure;
  /** The only plugin of its list: it starts open. */
  alone: boolean;
}): React.JSX.Element {
  const disclosure = disclosureOf(entry.key, alone);
  const partDisclosure = (partId: string) => disclosureOf(`${entry.key}/${partId}`, false);
  switch (entry.type) {
    case "tab":
      return <CustomTabCard tab={entry.tab} controls={controls} disclosure={disclosure} />;
    case "local":
      return (
        <LocalPluginCard
          bundle={entry.bundle}
          tabs={entry.tabs}
          controls={controls}
          opener={controls.pluginOpener}
          disclosure={disclosure}
          partDisclosure={partDisclosure}
        />
      );
    case "installed":
      return (
        <InstalledPluginCard
          plugin={entry.plugin}
          parts={entry.parts}
          controls={controls}
          disclosure={disclosure}
          partDisclosure={partDisclosure}
        />
      );
    case "theme":
      return <LocalThemeCard entry={entry} />;
    case "provider":
      return <LocalProviderCard entry={entry} />;
    case "single":
      return <InstalledSingleCard listing={entry.listing} />;
  }
}

const ICONS: Record<ElsewhereKind, typeof Plug> = { provider: Plug, theme: Palette, lsp: Code2 };

function KindIcon({ kind }: { kind: ElsewhereKind }): React.JSX.Element {
  const Icon = ICONS[kind];
  return <Icon className="size-4" aria-hidden />;
}

function LocalThemeCard({
  entry: { name, theme },
}: {
  entry: Extract<PluginEntry, { type: "theme" }>;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const broken = theme.issues.length > 0;
  return (
    <PlainPluginCard
      icon={<KindIcon kind="theme" />}
      name={name}
      badges={
        <StatusBadge tone={broken ? "blocking" : "ready"}>
          {broken
            ? t("customPlugins.state.invalid", "Invalid")
            : t("customPlugins.state.ready", "Ready")}
        </StatusBadge>
      }
      summary={pluginSummary(["theme"], theme.id, t)}
      action={<SetUpElsewhere kind="theme" name={name} />}
    />
  );
}

function LocalProviderCard({
  entry: { name, project },
}: {
  entry: Extract<PluginEntry, { type: "provider" }>;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <PlainPluginCard
      icon={<KindIcon kind="provider" />}
      name={name}
      summary={pluginSummary(["provider"], project.plugin_id ?? "", t)}
      action={<OpenProjectButton project={project} />}
    />
  );
}

function InstalledSingleCard({
  listing,
}: {
  listing: MarketplaceListing;
}): React.JSX.Element | null {
  const { t } = useUiTranslation();
  const { kind } = listing;
  if (kind !== "provider" && kind !== "theme" && kind !== "lsp") return null;
  const status = installedPartStatus(listing, t);
  return (
    <PlainPluginCard
      icon={<KindIcon kind={kind} />}
      name={listing.name}
      version={listing.installed?.version}
      badges={<StatusBadge tone={status.tone}>{status.label}</StatusBadge>}
      summary={pluginSummary([kind], listing.description || listing.id, t)}
      notes={
        status.hint ? (
          <span className="mt-0.5 block break-words text-xs text-muted-foreground">
            {status.hint}
          </span>
        ) : null
      }
      action={<SetUpElsewhere kind={kind} name={listing.name} />}
    />
  );
}
