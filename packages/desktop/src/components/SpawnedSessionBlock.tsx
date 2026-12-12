import { type UiTranslator, useUiTranslation } from "@/lib/i18n/ui";
import { memo, useCallback, useMemo, type ReactElement } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRightIcon } from "lucide-react";
import { useGetFeature } from "@/api/generated";
import { useAgentSessionContext } from "@/components/agent-session/agent-session-context";
import { navigateToFeatureIdOrHome } from "@/components/project-feature-navigation";
import { RemoteSpawnedSessionCard } from "@/components/RemoteSpawnedSessionCard";
import { ProviderMark, SpawnMetaLine } from "@/components/SpawnedSessionCardParts";
import { SpawnedSessionPeek } from "@/components/SpawnedSessionPeek";
import { agentCardClassName } from "@/components/subagents/SubagentCardParts";
import { SubagentStatusGlyph } from "@/components/subagents/SubagentStatusGlyph";
import { Skeleton } from "@/components/ui/skeleton";
import { AgentCardStatusGlyph, waitingLabel } from "@/components/UnifiedAgentCardStatus";
import { useFeatureAttention } from "@/hooks/useFeatureAttention";
import { usePointSidebarFeature } from "@/hooks/usePointSidebarFeature";
import { useScopedFeatureStatus } from "@/hooks/useScopedFeature";
import { useMachineScope, useMachineScopeFeatureId } from "@/lib/mesh/machine-scope";
import { apiErrorMessage } from "@/lib/api-errors";
import { useProviderMetadata } from "@/lib/provider-icons";
import { ATTENTION_LABEL } from "@/lib/sidebar-attention";
import { mcpResultText } from "@/lib/mcp-result";
import {
  parseRemoteSpawnResult,
  parseSpawnRequest,
  parseSpawnResult,
  type SpawnRequest,
  type SpawnResult,
} from "@/lib/spawned-session";
import { machineDisplayName, useMachineRegistryStore } from "@/stores/machine-registry-store";
import { useFeatureStatus } from "@/stores/session-status-selectors";
import type { PendingKind } from "@/types/agent";
import type { AgentBlockData } from "@/types/agent-block";

interface SpawnedSessionBlockProps {
  block: AgentBlockData;
  /** The call's tool result, once the spawn answered. */
  result?: AgentBlockData;
  basePath?: string;
}

/**
 * A conversation the agent spawned through Cadencr's project tools, drawn as a
 * sub-agent card. Unlike a provider sub-agent it wears its provider's mark (it
 * may run on another provider than its parent) and opens its own conversation
 * on click instead of unfolding in place.
 */
export const SpawnedSessionBlock = memo(function SpawnedSessionBlock({
  block,
  result,
  basePath,
}: SpawnedSessionBlockProps): ReactElement {
  const { t } = useUiTranslation();
  const request = useMemo(
    () => parseSpawnRequest(block.toolName ?? "", block.toolArgs),
    [block.toolName, block.toolArgs],
  );
  const spawned = useMemo(
    () => (result && !result.isError ? parseSpawnResult(result.content) : null),
    [result],
  );
  const remote = useMemo(
    () => (result && !result.isError && !spawned ? parseRemoteSpawnResult(result.content) : null),
    [result, spawned],
  );
  const machine = useMachineScope();
  if (spawned && machine) {
    return <MachineSpawnedCard request={request} spawned={spawned} nodeId={machine} />;
  }
  if (spawned) {
    return <SpawnedConversationCard request={request} spawned={spawned} basePath={basePath} />;
  }
  if (remote) return <RemoteSpawnedSessionCard request={request} spawned={remote} />;
  if (result) {
    return (
      <PendingSpawnCard
        request={request}
        state="failed"
        error={
          mcpResultText(result.content) ??
          t(
            "conversation.spawnedSessionBlock.theConversationCouldNotBeCreated",
            "The conversation could not be created.",
          )
        }
      />
    );
  }
  return <UnansweredSpawnCard request={request} />;
});

/**
 * A conversation spawned by a conversation shown from another machine: it
 * runs on that machine too, so it opens there (by its uuid in that machine's
 * list) instead of being looked up here.
 */
function MachineSpawnedCard({
  request,
  spawned,
  nodeId,
}: {
  request: SpawnRequest;
  spawned: SpawnResult;
  nodeId: string;
}): ReactElement {
  const machineName = useMachineRegistryStore((state) => machineDisplayName(state, nodeId));
  const uuid = useMachineRegistryStore(
    (state) =>
      state.snapshots[nodeId]?.features.find((item) => item.id === spawned.featureId)?.uuid ?? null,
  );
  const remote = useMemo(
    // Its parent follows it there; this machine does not.
    () => ({
      nodeId,
      machineName,
      sessionUuid: null,
      followed: false,
      conversationUuid: uuid,
      dispatchError: null,
    }),
    [machineName, nodeId, uuid],
  );
  return <RemoteSpawnedSessionCard request={request} spawned={remote} />;
}

/**
 * No answer yet. The parent's live state is the only signal: at work it is
 * starting the conversation, on a gate it most likely waits for this call's
 * approval, idle it ended without an answer (an interrupted turn).
 */
function UnansweredSpawnCard({ request }: { request: SpawnRequest }): ReactElement {
  const { featureId } = useAgentSessionContext();
  // Another machine's conversation has no session context here: its scope names it.
  const machineFeatureId = useMachineScopeFeatureId();
  const { status, kind } = useScopedFeatureStatus(machineFeatureId ?? featureId);
  const state = status === "agent" ? "starting" : status === "question" ? "waiting" : "stopped";
  return <PendingSpawnCard request={request} state={state} kind={kind} />;
}

type PendingState = "starting" | "waiting" | "stopped" | "failed";

function pendingLabel(state: PendingState, kind: PendingKind | null, t: UiTranslator): string {
  if (state === "starting")
    return t("conversation.spawnedSessionBlock.startingConversation", "Starting conversation");
  if (state === "waiting") return waitingLabel(kind);
  return state === "failed"
    ? t("conversation.spawnedSessionBlock.couldNotStart", "Could not start")
    : t("conversation.spawnedSessionBlock.notStarted", "Not started");
}

function PendingSpawnCard({
  request,
  state,
  kind = null,
  error,
}: {
  request: SpawnRequest;
  state: PendingState;
  kind?: PendingKind | null;
  error?: string;
}): ReactElement {
  const { t } = useUiTranslation();
  const label = pendingLabel(state, kind, t);
  const provider = useProviderMetadata(request.provider, null, "mono");
  return (
    <section
      data-tool-family="task"
      aria-label={t("sidebar.spawn.pendingStatus", "Spawned conversation: {{status}}", {
        status: label,
      })}
      className={agentCardClassName(state === "failed")}
    >
      <div className="flex h-8 min-w-0 items-center gap-2 px-3 text-xs">
        {state === "waiting" ? (
          <AgentCardStatusGlyph state="waiting" kind={kind} />
        ) : (
          <SubagentStatusGlyph status={state === "starting" ? "running" : state} label={label} />
        )}
        <ProviderMark provider={provider} />
        <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-foreground">
          {request.title ??
            t("conversation.spawnedSessionBlock.newConversation", "New conversation")}
        </span>
        <span className="shrink-0 text-[11px] text-muted-foreground">{label}</span>
      </div>
      <SpawnMetaLine
        provider={provider}
        // Unknown until the spawn answers: omitted rather than guessed.
        model={request.model}
        effort={request.thinkingLevel}
        trailing={
          error ? (
            <span className="line-clamp-2 whitespace-normal text-(--acc-red)" title={error}>
              {error}
            </span>
          ) : null
        }
      />
    </section>
  );
}

function SpawnedConversationCard({
  request,
  spawned,
  basePath,
}: {
  request: SpawnRequest;
  spawned: SpawnResult;
  basePath?: string;
}): ReactElement {
  const { t } = useUiTranslation();
  const navigate = useNavigate();
  const { featureId } = spawned;
  const featureQuery = useGetFeature(featureId);
  const feature = featureQuery.data;
  const attention = useFeatureAttention(featureId);
  const { status, kind } = useFeatureStatus(featureId);
  const point = usePointSidebarFeature(featureId);
  const projectId = feature?.project_id ?? spawned.projectId;
  // A conversation that no longer loads (deleted) must not open onto nothing.
  const canOpen = projectId != null && !featureQuery.isError;
  const open = useCallback((): void => {
    if (projectId == null) return;
    navigateToFeatureIdOrHome(navigate, projectId, featureId);
  }, [featureId, navigate, projectId]);
  const title = feature?.title ?? request.title;
  const provider = useProviderMetadata(feature?.runtime_provider ?? request.provider, null, "mono");
  const statusLabel =
    attention.state === "waiting" ? waitingLabel(kind) : ATTENTION_LABEL[attention.state];
  return (
    <section
      data-tool-family="task"
      data-spawned-feature-id={featureId}
      aria-label={t(
        "sidebar.spawn.conversationStatus",
        "Spawned conversation {{title}}: {{status}}",
        { title: title ?? featureId, status: statusLabel },
      )}
      className={agentCardClassName(attention.state === "failed")}
    >
      <button
        type="button"
        onClick={open}
        disabled={!canOpen}
        {...point}
        title={
          canOpen ? t("sidebar.spawn.openConversationTooltip", "Open this conversation") : undefined
        }
        aria-label={t(
          "sidebar.spawn.openConversationStatus",
          "Open conversation {{title}} · {{status}}",
          { title: title ?? featureId, status: statusLabel },
        )}
        className="group flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-3 text-left text-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-default"
      >
        <span title={statusLabel} className="inline-flex shrink-0">
          <AgentCardStatusGlyph state={attention.state} kind={kind} />
        </span>
        <ProviderMark provider={provider} />
        {title ? (
          <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-foreground">
            {title}
          </span>
        ) : featureQuery.isLoading ? (
          <Skeleton className="h-3.5 min-w-0 flex-1" />
        ) : (
          <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-foreground">
            {t("conversation.spawnedSessionBlock.conversationWithId", "Conversation {{id}}", {
              id: featureId,
            })}
          </span>
        )}
        {canOpen && (
          <ArrowUpRightIcon
            aria-hidden="true"
            className="size-3 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
          />
        )}
      </button>
      <SpawnMetaLine
        provider={provider}
        model={
          feature?.model_session ??
          request.model ??
          t("conversation.spawnedSessionBlock.defaultModel", "Default model")
        }
        effort={feature?.thinking_effort ?? request.thinkingLevel}
        project={spawned.crossProject ? spawned.projectName : null}
        trailing={spawnProblem(spawned, featureQuery.error, t)}
      />
      {!featureQuery.isError && (
        <SpawnedSessionPeek featureId={featureId} status={status} basePath={basePath} />
      )}
    </section>
  );
}

/** What went wrong after the spawn answered: the conversation is gone, or never got its prompt. */
function spawnProblem(
  spawned: SpawnResult,
  featureError: unknown,
  t: UiTranslator,
): ReactElement | null {
  if (featureError) {
    return (
      <span
        className="truncate text-(--acc-red)"
        title={apiErrorMessage(
          featureError,
          t("conversation.spawnedSessionBlock.unknownError", "unknown error"),
        )}
      >
        {t("conversation.spawnedSessionBlock.conversationUnavailable", "Conversation unavailable")}
      </span>
    );
  }
  if (!spawned.dispatchError) return null;
  return (
    <span className="truncate text-(--acc-red)" title={spawned.dispatchError}>
      {t("conversation.spawnedSessionBlock.firstPromptNotSent", "First prompt not sent")}
    </span>
  );
}
