import { memo, type CSSProperties, type ReactElement } from "react";
import { useUiTranslation } from "@/lib/i18n/ui";
import { AgentIcon } from "@/components/AgentIcon";
import { ConversationResources } from "@/components/ConversationResources";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { isRemoteRowId } from "@/lib/mesh/remote-row-ids";
import { useProviderMetadata } from "@/lib/provider-icons";
import { cn } from "@/lib/utils";
import { thinkingEffortLabel, parseThinkingEffort } from "@/shared/thinking-effort";
import { useSidebarOption } from "@/stores/sidebar-config-store";

/** A provider's mono mark tinted with the text color; an agent glyph without one. */
export function ProviderMonoMark({
  iconSrc,
  scale,
  className,
}: {
  iconSrc?: string | null;
  scale?: number | null;
  className?: string;
}): ReactElement {
  if (!iconSrc) return <AgentIcon className={cn("size-3.5", className)} aria-hidden />;
  return (
    <span
      aria-hidden
      className={cn("provider-mark-tint size-3.5", className)}
      style={
        {
          "--provider-mark": `url("${iconSrc}")`,
          "--provider-mark-size": `${(scale ?? 1) * 100}%`,
        } as CSSProperties
      }
    />
  );
}

interface SidebarProviderBadgeProps {
  /** The conversation whose CPU and memory the tooltip measures; without one it only names the agent. */
  featureId?: number;
  providerId?: string | null;
  modelId?: string | null;
  thinkingEffort?: string | null;
}

/**
 * Identity only: live status belongs to the leading status indicator. Its
 * tooltip also says what the conversation's processes cost this machine.
 */
export const SidebarProviderBadge = memo(function SidebarProviderBadge({
  featureId,
  providerId,
  modelId,
  thinkingEffort,
}: SidebarProviderBadgeProps): ReactElement | null {
  const { t } = useUiTranslation();
  const meta = useProviderMetadata(providerId, null, "mono");
  const providerDisplay = useSidebarOption("provider");
  if (!meta || providerDisplay === "hidden") return null;

  const effort = parseThinkingEffort(thinkingEffort ?? undefined);
  const detail = [
    meta.label,
    modelId?.trim() || t("sidebar.provider.defaultModel", "Default"),
    effort ? thinkingEffortLabel(effort) : t("sidebar.provider.defaultEffort", "Default"),
  ].join(" · ");
  // This service measures its own machine only; preview samples share the
  // negative ids of other machines' conversations.
  const isMeasured = featureId !== undefined && !isRemoteRowId(featureId);

  return (
    <ShortcutTooltip
      label={detail}
      content={
        isMeasured ? (
          <div className="flex min-w-60 flex-col gap-1.5 py-1">
            <p className="text-foreground">{detail}</p>
            <ConversationResources featureId={featureId} />
          </div>
        ) : undefined
      }
      toRight
      className="sidebar-provider-logo shrink-0"
    >
      <span
        role="img"
        aria-label={detail}
        data-provider-mark="mono"
        className="inline-flex size-3.5 items-center justify-center text-muted-foreground"
      >
        <ProviderMonoMark iconSrc={meta.iconSrc} scale={meta.monoIconScale} />
      </span>
    </ShortcutTooltip>
  );
});
