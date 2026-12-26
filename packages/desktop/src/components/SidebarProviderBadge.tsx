import { memo, type CSSProperties, type ReactElement } from "react";
import { AgentIcon } from "@/components/AgentIcon";
import { useAgentIdentity, type AgentIdentityInput } from "@/hooks/useAgentIdentity";
import { cn } from "@/lib/utils";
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

/**
 * Identity only: live status belongs to the leading status indicator, and
 * what the agent costs this machine to the row's details.
 */
export const SidebarProviderBadge = memo(function SidebarProviderBadge(
  props: AgentIdentityInput,
): ReactElement | null {
  const identity = useAgentIdentity(props);
  const providerDisplay = useSidebarOption("provider");
  if (!identity || providerDisplay === "hidden") return null;
  const { meta, detail } = identity;
  return (
    <span
      role="img"
      aria-label={detail}
      data-provider-mark="mono"
      className="sidebar-provider-logo inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground"
    >
      <ProviderMonoMark iconSrc={meta.iconSrc} scale={meta.monoIconScale} />
    </span>
  );
});
