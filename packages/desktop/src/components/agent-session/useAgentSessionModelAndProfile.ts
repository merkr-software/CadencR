import { translateUi } from "@/lib/i18n/ui";
import { useCallback, useMemo } from "react";
import { PROVIDER_IDS } from "@/lib/providers";
import { useAgentCatalog } from "../../api/agentRuntime";
import { toastError } from "@/lib/api-errors";
import { sessionToastScope } from "@/lib/ws-session-id";
import { useSessionCommandPending } from "@/hooks/useSessionCommandPending";
import { FAST_MODE_COMMAND_KINDS } from "@/stores/ws-session-commands";
import type { AgentSessionProps } from "./types";
import { useAgentSessionModelState } from "./useAgentSessionModelState";
import { useClaudeProfileSelection } from "./useClaudeProfileSelection";

export function useAgentSessionModelAndProfile(
  props: AgentSessionProps,
  agentCatalogData: ReturnType<typeof useAgentCatalog>["data"],
  scrollToBottom: () => void,
) {
  const {
    selection,
    onProviderChange,
    runtimeProvider,
    blocks,
    claudeProfileSelection,
    wsSessionId,
    onSend,
  } = props;

  const model = useAgentSessionModelState({
    agentCatalog: agentCatalogData,
    currentProviderId: selection?.providerId,
    currentModelId: selection?.modelId,
    runtimeProvider,
    onProviderChange,
    hasConversation: blocks.length > 0,
  });

  // Embedded cards run without a catalog, so `model.activeProviderId` is the
  // Claude fallback there; trust the session's known provider instead, or a
  // cold card forwards a profile to a provider that rejects it.
  const profileProviderId = agentCatalogData
    ? model.activeProviderId
    : (selection?.providerId ?? model.activeProviderId);
  const isClaudeProvider =
    profileProviderId === PROVIDER_IDS.CLAUDE_CODE || runtimeProvider === PROVIDER_IDS.CLAUDE_CODE;
  const supportsProfiles = Boolean(
    agentCatalogData?.providers.find((provider) => provider.id === model.activeProviderId)
      ?.profile_capability,
  );
  // The prompt runs on the provider the session confirmed, which the composer
  // can differ from (a fallback while that provider is unavailable). Before
  // the session knows its provider the pick still goes out: the backend
  // ignores a profile its provider cannot apply.
  const sessionProviderId = selection?.providerId ?? runtimeProvider;
  const sendsProfile =
    (!sessionProviderId || sessionProviderId === profileProviderId) &&
    (supportsProfiles || isClaudeProvider);

  const localClaudeProfileSelection = useClaudeProfileSelection({
    isClaudeProvider: isClaudeProvider && claudeProfileSelection == null,
    wsSessionId,
  });
  const profile = claudeProfileSelection ?? localClaudeProfileSelection;

  // Pending from the session's command queue: a change on the wire or waiting
  // for a reconnect. The value shown changes only on the backend's answer.
  const isFastModePending = useSessionCommandPending(wsSessionId, FAST_MODE_COMMAND_KINDS);
  const handleFastModeChange = useCallback(
    async (enabled: boolean): Promise<void> => {
      if (!props.onFastModeChange || isFastModePending) return;
      try {
        await props.onFastModeChange(enabled);
      } catch (error) {
        toastError(
          error,
          translateUi(
            "conversation.stream.useAgentSessionModelAndProfile.couldNotUpdateFastMode",
            "Could not update fast mode",
          ),
          sessionToastScope(wsSessionId),
        );
      }
    },
    [isFastModePending, props.onFastModeChange, wsSessionId],
  );

  const handleSend = useCallback(
    (
      message: string,
      images?: Parameters<AgentSessionProps["onSend"]>[1],
      options?: Parameters<AgentSessionProps["onSend"]>[3],
    ) => {
      scrollToBottom();
      const claudeProfile = sendsProfile ? profile.promptProfile : undefined;
      return onSend(message, images, claudeProfile, options);
    },
    [onSend, profile.promptProfile, scrollToBottom, sendsProfile],
  );

  // A `cadencr-ui` widget's answer: Cadencr-generated, so the transcript
  // hides it and the widget shows what it sent.
  const sendUiSubmission = useCallback(
    (text: string, messageUuid: string) =>
      Promise.resolve(handleSend(text, undefined, { source: "ui_submission", messageUuid })),
    [handleSend],
  );

  const visibleProviders = useMemo(
    () =>
      model.canChangeProvider
        ? model.providerOptions
        : model.providerOptions.filter((provider) => provider.id === model.activeProviderId),
    [model.activeProviderId, model.canChangeProvider, model.providerOptions],
  );

  return {
    model,
    isClaudeProvider: supportsProfiles || isClaudeProvider,
    profile,
    handleSend,
    sendUiSubmission,
    visibleProviders,
    isFastModePending,
    handleFastModeChange,
  };
}
