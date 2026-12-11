import type { ReactElement } from "react";
import { useCallback } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRightIcon, MonitorIcon } from "lucide-react";
import { ProviderMark, SpawnMetaLine } from "@/components/SpawnedSessionCardParts";
import { agentCardClassName } from "@/components/subagents/SubagentCardParts";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useProviderMetadata } from "@/lib/provider-icons";
import type { RemoteSpawnResult, SpawnRequest } from "@/lib/spawned-session";

/**
 * A conversation the agent started on another machine of the mesh. This
 * machine does not follow it, so the card names where it runs instead of a
 * live status, and opens it through that machine's client.
 */
export function RemoteSpawnedSessionCard({
  request,
  spawned,
}: {
  request: SpawnRequest;
  spawned: RemoteSpawnResult;
}): ReactElement {
  const { t } = useUiTranslation();
  const navigate = useNavigate();
  const { nodeId, machineName, conversationUuid } = spawned;
  const provider = useProviderMetadata(request.provider, null, "mono");
  const title =
    request.title ?? t("conversation.spawnedSessionBlock.newConversation", "New conversation");
  const where = t("conversation.spawnedSessionBlock.onMachine", "On {{machine}}", {
    machine: machineName,
  });
  const open = useCallback((): void => {
    if (!conversationUuid) return;
    void navigate({
      to: "/machines/$machineId/conversations/$conversationUuid",
      params: { machineId: nodeId, conversationUuid },
    });
  }, [conversationUuid, navigate, nodeId]);
  return (
    <section
      data-tool-family="task"
      data-spawned-node-id={nodeId}
      aria-label={t(
        "sidebar.spawn.conversationStatus",
        "Spawned conversation {{title}}: {{status}}",
        {
          title,
          status: where,
        },
      )}
      className={agentCardClassName(false)}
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
        <MonitorIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        <ProviderMark provider={provider} />
        <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-foreground">
          {title}
        </span>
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
        trailing={
          spawned.dispatchError ? (
            <span className="truncate text-(--acc-red)" title={spawned.dispatchError}>
              {t("conversation.spawnedSessionBlock.firstPromptNotSent", "First prompt not sent")}
            </span>
          ) : null
        }
      />
    </section>
  );
}
