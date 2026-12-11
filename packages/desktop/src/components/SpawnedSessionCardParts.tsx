import type { ReactElement, ReactNode } from "react";
import { ProviderMonoMark } from "@/components/SidebarProviderBadge";
import { effortLabel, MetaItemList, type MetaItem } from "@/components/subagents/SubagentCardParts";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { useProviderMetadata } from "@/lib/provider-icons";

export type ProviderMeta = ReturnType<typeof useProviderMetadata>;

/**
 * The provider the conversation runs on: what sets it apart from a provider
 * sub-agent. Decorative: the meta line names the provider.
 */
export function ProviderMark({ provider }: { provider: ProviderMeta }): ReactElement {
  return (
    <span
      aria-hidden="true"
      title={provider?.label}
      data-provider-mark="mono"
      className="inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground"
    >
      <ProviderMonoMark iconSrc={provider?.iconSrc} scale={provider?.monoIconScale} />
    </span>
  );
}

/** Provider, model and effort, so a cross-provider spawn reads at a glance. */
export function SpawnMetaLine({
  provider,
  model,
  effort,
  project,
  trailing,
}: {
  provider: ProviderMeta;
  model: string | null | undefined;
  effort: string | null | undefined;
  project?: string | null;
  trailing: ReactNode;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const items: MetaItem[] = [];
  if (provider?.label) items.push({ key: "provider", node: <span>{provider.label}</span> });
  if (model?.trim()) {
    items.push({
      key: "model",
      node: <span className="truncate font-mono text-foreground/80">{model.trim()}</span>,
    });
  }
  if (effort) items.push({ key: "effort", node: <span>{effortLabel(effort, t)}</span> });
  if (project)
    items.push({
      key: "project",
      node: (
        <span className="truncate">
          {t("conversation.spawnedSessionBlock.inProject", "in {{project}}", { project })}
        </span>
      ),
    });
  if (trailing) items.push({ key: "trailing", node: trailing });
  return <MetaItemList items={items} className="px-3 pb-2 pl-[34px]" />;
}
