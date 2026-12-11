import type { ReactElement } from "react";
import { memo, useCallback } from "react";
import { ArrowUpRightIcon } from "lucide-react";
import { useAgentSessionContext } from "@/components/agent-session/agent-session-context";
import {
  type RemoteCardStatus,
  remoteCardStatus,
  remoteStatusClass,
  remoteStatusLabel,
  RemoteStatusGlyph,
} from "@/components/RemoteSpawnedSessionStatus";
import { ProviderMark, SpawnMetaLine } from "@/components/SpawnedSessionCardParts";
import { agentCardClassName } from "@/components/subagents/SubagentCardParts";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useOpenRemoteConversation } from "@/lib/mesh/remote-conversation-route";
import { remoteFollowState, useRemoteFollow } from "@/lib/mesh/remote-follow";
import { useProviderMetadata } from "@/lib/provider-icons";
import type { RemoteSpawnResult, SpawnRequest } from "@/lib/spawned-session";
import { cn } from "@/lib/utils";

/**
 * A conversation the agent started on another machine of the mesh, opened
 * through that machine's client. When this conversation follows it, the card
 * shows its live state there (running, waiting for an answer, done, failed),
 * as the service's follow of that machine last heard it.
 */
export const RemoteSpawnedSessionCard = memo(function RemoteSpawnedSessionCard({
  request,
  spawned,
}: {
  request: SpawnRequest;
  spawned: RemoteSpawnResult;
}): ReactElement {
  const { t } = useUiTranslation();
  const openRemote = useOpenRemoteConversation();
  const { nodeId, machineName, conversationUuid } = spawned;
  const provider = useProviderMetadata(request.provider, null, "mono");
  const { featureId } = useAgentSessionContext();
  const lookup = useRemoteFollow(
    spawned.followed ? featureId : null,
    nodeId,
    spawned.followed ? spawned.sessionUuid : null,
  );
  const status = remoteCardStatus(spawned.followed, lookup);
  const statusLabel = remoteStatusLabel(status, t);
  const title =
    request.title ?? t("conversation.spawnedSessionBlock.newConversation", "New conversation");
  const where = t("conversation.spawnedSessionBlock.onMachine", "On {{machine}}", {
    machine: machineName,
  });
  const state = status.kind === "followed" ? remoteFollowState(status.follow) : status.kind;
  const open = useCallback((): void => {
    if (conversationUuid) openRemote({ nodeId, uuid: conversationUuid });
  }, [conversationUuid, nodeId, openRemote]);
  return (
    <section
      data-tool-family="task"
      data-spawned-node-id={nodeId}
      aria-label={t(
        "sidebar.spawn.conversationStatus",
        "Spawned conversation {{title}}: {{status}}",
        {
          title,
          status: statusLabel ? `${statusLabel} · ${where}` : where,
        },
      )}
      data-remote-state={state}
      className={agentCardClassName(state === "failed")}
    >
      <button
        type="button"
        onClick={open}
        disabled={!conversationUuid}
        title={
          conversationUuid
            ? t("sidebar.spawn.openConversationTooltip", "Open this conversation")
            : undefined
        }
        className="group flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-3 text-left text-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-default"
      >
        <RemoteStatusGlyph status={status} />
        <ProviderMark provider={provider} />
        <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-foreground">
          {title}
        </span>
        {statusLabel && (
          <span className={cn("shrink-0 text-[11px] font-medium", remoteStatusClass(status))}>
            {statusLabel}
          </span>
        )}
        <span className="shrink-0 text-[11px] text-muted-foreground">{where}</span>
        {conversationUuid && (
          <ArrowUpRightIcon
            aria-hidden="true"
            className="size-3 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
          />
        )}
      </button>
      <SpawnMetaLine
        provider={provider}
        model={request.model}
        effort={request.thinkingLevel}
        trailing={<RemoteSpawnTrouble spawned={spawned} status={status} />}
      />
    </section>
  );
});

/** Why the card may not tell the whole story: unsent brief, unreachable machine. */
function RemoteSpawnTrouble({
  spawned,
  status,
}: {
  spawned: RemoteSpawnResult;
  status: RemoteCardStatus;
}): ReactElement | null {
  const { t } = useUiTranslation();
  if (spawned.dispatchError) {
    return (
      <span className="truncate text-(--acc-red)" title={spawned.dispatchError}>
        {t("conversation.spawnedSessionBlock.firstPromptNotSent", "First prompt not sent")}
      </span>
    );
  }
  const lastError = status.kind === "followed" ? status.follow.last_error : null;
  if (!lastError) return null;
  return (
    <span className="truncate text-(--acc-yellow)" title={lastError}>
      {t(
        "conversation.spawnedSessionBlock.remote.unreachable",
        "{{machine}} unreachable: last state heard",
        { machine: spawned.machineName },
      )}
    </span>
  );
}
