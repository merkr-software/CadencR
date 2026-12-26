import { memo, type ReactElement } from "react";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { LaunchPlace } from "@/lib/launch/launch-plan";
import { ProviderIcon, useProviderMetadata } from "@/lib/provider-icons";
import type { TurnClock } from "@/lib/turn-clock";
import { cn } from "@/lib/utils";
import { inPath, ROW_PX } from "./launch-geometry";
import { agentStageLabel } from "./launch-labels";
import { LaunchElapsed } from "./LaunchElapsed";
import { LaunchRailRow } from "./LaunchRail";
import { LaunchSwap } from "./LaunchSwap";
import { useAgentStart } from "./useConversationLaunch";

interface LaunchAgentRowProps {
  sessionId: string;
  place: LaunchPlace;
  lane: number;
  clock: TurnClock | null;
}

/**
 * The agent getting ready: it stands where its first words will, and holds
 * the turn's clock until then.
 */
export const LaunchAgentRow = memo(function LaunchAgentRow({
  sessionId,
  place,
  lane,
  clock,
}: LaunchAgentRowProps): ReactElement {
  const { t } = useUiTranslation();
  const { providerId, stage } = useAgentStart(sessionId, place);
  const provider = useProviderMetadata(providerId);
  const waiting = stage === "waiting";
  return (
    <LaunchRailRow
      lane={lane}
      size="agent"
      state={waiting ? "pending" : "active"}
      edges={[{ path: inPath(lane, ROW_PX, "agent") }]}
      delayMs={300}
      icon={
        <ProviderIcon providerId={providerId} alt="" className="launch-logo size-4 rounded-[3px]" />
      }
    >
      <span className="shrink-0 font-medium">
        {provider?.label ?? t("conversation.launch.agent", "Agent")}
      </span>
      <LaunchSwap
        text={agentStageLabel(stage, place, t)}
        className={cn("shrink-0 text-muted-foreground", !waiting && "launch-stage")}
      />
      {clock?.model && (
        <span
          title={clock.model}
          className="min-w-0 truncate font-mono text-[11px] text-muted-foreground/70 @max-[26rem]:hidden"
        >
          {clock.model}
        </span>
      )}
      {clock && <LaunchElapsed sinceMs={clock.startedAtMs} />}
    </LaunchRailRow>
  );
});
