import { useUiTranslation } from "@/lib/i18n/ui";
import { useNavigate } from "@tanstack/react-router";
import { Loader2Icon } from "lucide-react";
import { memo, useCallback, type ReactElement } from "react";
import { useGetFeature, type AgentMessageOrigin, type Feature } from "@/api/generated";
import { navigateToFeatureIdOrHome } from "@/components/project-feature-navigation";
import { formatStreamTimestamp } from "@/lib/date-utils";
import { ProviderIcon } from "@/lib/provider-icons";
import { usePointSidebarFeature } from "@/hooks/usePointSidebarFeature";
import { useMachineScope } from "@/lib/mesh/machine-scope";
import { useOpenRemoteConversation } from "@/lib/mesh/remote-conversation-route";
import { useMachineRegistryStore } from "@/stores/machine-registry-store";

interface AgentMessageSenderProps {
  origin: AgentMessageOrigin;
  /** When the message was sent; the tab replaces the stream's "User · time" line. */
  sentAt?: string;
}

/**
 * The sender tab of a message another conversation's agent sent: an "Agent"
 * eyebrow, that conversation's provider mark and title, then the time.
 * Pointing at the title lights the conversation up in the sidebar; a click
 * opens it.
 */
export const AgentMessageSender = memo(function AgentMessageSender({
  origin,
  sentAt,
}: AgentMessageSenderProps): ReactElement {
  const { t } = useUiTranslation();
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs">
      <span className="shrink-0 text-[10.5px] font-semibold tracking-wide text-muted-foreground uppercase">
        {t("conversation.stream.agentMessageSender.agent", "Agent")}
      </span>
      <SenderName origin={origin} />
      {sentAt && (
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {formatStreamTimestamp(sentAt)}
        </span>
      )}
    </span>
  );
});

function SenderName({ origin }: { origin: AgentMessageOrigin }): ReactElement {
  const machine = useMachineScope();
  // Another machine's ids: its own list names the sender, never this machine's.
  if (machine !== null) return <MachineSenderName nodeId={machine} origin={origin} />;
  return <LocalSenderName origin={origin} />;
}

function LocalSenderName({ origin }: { origin: AgentMessageOrigin }): ReactElement {
  const { t } = useUiTranslation();
  const sourceFeatureId = origin.sourceFeatureId ?? 0;
  const featureQuery = useGetFeature(sourceFeatureId, {
    query: { enabled: Boolean(origin.sourceFeatureId) },
  });
  const feature = featureQuery.data;

  if (featureQuery.isLoading) {
    return (
      <span className="inline-flex items-center gap-1 text-muted-foreground">
        <Loader2Icon className="size-3 animate-spin" aria-hidden="true" />
        {t("conversation.stream.agentMessageSender.loadingSender", "Loading sender…")}
      </span>
    );
  }
  if (feature) return <SourceConversationButton feature={feature} note={origin.note} />;

  return (
    <UnknownSender
      origin={origin}
      error={
        featureQuery.isError
          ? t(
              "conversation.stream.agentMessageSender.conversationCouldNotBeLoaded",
              "Conversation could not be loaded",
            )
          : null
      }
    />
  );
}

/**
 * A sender on another machine, from that machine's list of conversations;
 * one it no longer lists (archived) is named by its session.
 */
function MachineSenderName({
  nodeId,
  origin,
}: {
  nodeId: string;
  origin: AgentMessageOrigin;
}): ReactElement {
  const { t } = useUiTranslation();
  const open = useOpenRemoteConversation();
  const feature = useMachineRegistryStore((state) =>
    origin.sourceFeatureId
      ? state.snapshots[nodeId]?.features.find((item) => item.id === origin.sourceFeatureId)
      : undefined,
  );
  if (!feature) return <UnknownSender origin={origin} error={null} />;
  return (
    <button
      type="button"
      onClick={() => open({ nodeId, uuid: feature.uuid })}
      className="-my-0.5 inline-flex min-w-0 items-center gap-1.5 rounded px-1 py-0.5 font-medium text-foreground transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      title={origin.note ?? undefined}
      aria-label={t(
        "conversation.stream.agentMessageSender.sentByOpenConversation",
        "Sent by {{title}}. Open conversation",
        { title: feature.title },
      )}
    >
      <ProviderIcon
        providerId={feature.runtime_provider}
        alt=""
        variant="mono"
        className="size-3 shrink-0"
      />
      <span className="truncate">{feature.title}</span>
    </button>
  );
}

function UnknownSender({
  origin,
  error,
}: {
  origin: AgentMessageOrigin;
  error: string | null;
}): ReactElement {
  const { t } = useUiTranslation();
  const tooltip = [error, origin.note].filter((part): part is string => Boolean(part));
  return (
    <span className="truncate font-medium text-foreground" title={tooltip.join(" · ") || undefined}>
      {origin.sourceSessionId
        ? t("conversation.stream.agentMessageSender.session", "Session {{sessionId}}", {
            sessionId: origin.sourceSessionId,
          })
        : t("conversation.stream.agentMessageSender.anotherConversation", "Another conversation")}
    </span>
  );
}

function SourceConversationButton({
  feature,
  note,
}: {
  feature: Feature;
  note: string | null | undefined;
}): ReactElement {
  const { t } = useUiTranslation();
  const navigate = useNavigate();
  const point = usePointSidebarFeature(feature.id);
  const openConversation = useCallback((): void => {
    navigateToFeatureIdOrHome(navigate, feature.project_id, feature.id);
  }, [feature.id, feature.project_id, navigate]);

  return (
    <button
      type="button"
      onClick={openConversation}
      {...point}
      className="-my-0.5 inline-flex min-w-0 items-center gap-1.5 rounded px-1 py-0.5 font-medium text-foreground transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      title={[
        t(
          "conversation.stream.agentMessageSender.sentByThisConversationSAgentOpen",
          "Sent by this conversation's agent — open it",
        ),
        note,
      ]
        .filter(Boolean)
        .join(" · ")}
      aria-label={t(
        "conversation.stream.agentMessageSender.sentByOpenConversation",
        "Sent by {{title}}. Open conversation",
        { title: feature.title },
      )}
    >
      <ProviderIcon
        providerId={feature.runtime_provider}
        alt=""
        variant="mono"
        className="size-3 shrink-0"
      />
      <span className="truncate">{feature.title}</span>
    </button>
  );
}
