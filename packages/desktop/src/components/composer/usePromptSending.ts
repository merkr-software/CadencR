import { useCallback } from "react";
import { usePromptScheduleControl } from "@/hooks/usePromptScheduleControl";
import { useWsSessionStore } from "@/stores/ws-session-store";
import type { WsSessionStore } from "@/stores/ws-session-types";
import type { AgentPromptBarProps, SplitSendAction } from "../agent-prompt-bar-types";
import { useAgentPromptSend } from "../agent-prompt-send";
import { useContextualSend } from "./useContextualSend";
import { useQueueSend } from "./useQueueSend";
import { useVirtualSkillWizard } from "./useVirtualSkillWizard";
import type { PromptState, SpecialPromptState } from "../useAgentPromptBarController";

/** Text, attachments or context to send; a shell command takes text only. */
function hasSendableContent(
  state: PromptState,
  isShellCommandMode: boolean,
  contextItemCount: number,
): boolean {
  const attachmentCount = state.attachments.attachments.length;
  if (isShellCommandMode) return state.text.slice(1).trim().length > 0 && attachmentCount === 0;
  return state.text.trim().length > 0 || attachmentCount > 0 || contextItemCount > 0;
}

function useSendDispatchers({
  canSend,
  isBlocked,
  isShellCommandMode,
  onSend,
  splitSendActions,
  withContext,
  runSend,
  textRef,
}: {
  canSend: boolean;
  isBlocked: () => boolean;
  isShellCommandMode: boolean;
  onSend: AgentPromptBarProps["onSend"];
  splitSendActions: AgentPromptBarProps["splitSendActions"];
  withContext: ReturnType<typeof useContextualSend>["withContext"];
  runSend: ReturnType<typeof useAgentPromptSend>["runSend"];
  textRef: PromptState["textRef"];
}) {
  const handleSend = useCallback((): void => {
    if (!canSend || isBlocked()) return;
    const run = isShellCommandMode ? onSend : withContext(onSend);
    void runSend(run, textRef.current.trim());
  }, [canSend, isBlocked, isShellCommandMode, onSend, runSend, textRef, withContext]);
  const handleSplitAction = useCallback(
    (action: SplitSendAction): void => {
      if (canSend && !isBlocked()) {
        void runSend(withContext(action.onClick), textRef.current.trim());
      }
    },
    [canSend, isBlocked, runSend, textRef, withContext],
  );
  const handleEnterSend = useCallback((): boolean => {
    if (!canSend || isBlocked()) return true;
    if (!isShellCommandMode && splitSendActions?.length) {
      handleSplitAction(splitSendActions[0]);
    } else {
      handleSend();
    }
    return true;
  }, [canSend, handleSend, handleSplitAction, isBlocked, isShellCommandMode, splitSendActions]);
  return { handleSend, handleSplitAction, handleEnterSend };
}

export function usePromptSending(
  props: AgentPromptBarProps,
  state: PromptState,
  special: SpecialPromptState,
  isShellCommandMode: boolean,
) {
  const { wsSessionId } = props;
  const selectProfileChanging = useCallback(
    (state: WsSessionStore) =>
      wsSessionId != null &&
      state.sessions[wsSessionId]?.pendingCommandActions.includes("profile.set") === true,
    [wsSessionId],
  );
  const profileChanging = useWsSessionStore(selectProfileChanging);
  const getAttachments = useCallback(
    () => state.attachments.attachments,
    [state.attachments.attachments],
  );
  const { addHistoryEntry } = state;
  // Auto in the skill wizard asks the placement for this project and agent.
  const skillWizard = useVirtualSkillWizard(state.text, props);
  const isBlocked = useCallback(
    () => skillWizard.isBusyNow() || selectProfileChanging(useWsSessionStore.getState()),
    [selectProfileChanging, skillWizard.isBusyNow],
  );
  const send = useAgentPromptSend({
    editorRef: state.editorRef,
    setText: state.setText,
    clearAttachments: state.attachments.clearAttachments,
    restoreAttachments: state.attachments.restoreAttachments,
    saveDraft: state.draft.saveDraft,
    addHistoryEntry,
    getAttachments,
    textRef: state.textRef,
    interactedRef: state.interactedRef,
    sendInFlightRef: state.sendInFlightRef,
    takesFocusRef: state.takesFocusRef,
  });
  const contextual = useContextualSend(state.composerKey, props, skillWizard.decorate);
  const canSend =
    hasSendableContent(state, isShellCommandMode, contextual.contextItemCount) &&
    !props.disabled &&
    !send.sending &&
    !profileChanging &&
    !skillWizard.isBusy &&
    !special.permissionDeferred &&
    !special.permissionLater;
  const dispatchers = useSendDispatchers({
    canSend,
    isBlocked,
    isShellCommandMode,
    onSend: props.onSend,
    splitSendActions: props.splitSendActions,
    withContext: contextual.withContext,
    runSend: send.runSend,
    textRef: state.textRef,
  });
  const scheduleControl = usePromptScheduleControl({
    onScheduleRequest: props.onScheduleRequest,
    featureId: props.featureId,
    enabled: canSend && state.text.trim().length > 0,
    isBlocked,
    textRef: state.textRef,
    decorate: skillWizard.decorateScheduled,
    editorRef: state.editorRef,
    setText: state.setText,
    saveDraft: state.draft.saveDraft,
    addHistoryEntry,
    interactedRef: state.interactedRef,
  });
  const queue = useQueueSend({
    queueTarget: state.queueTarget,
    isRunning: props.status === "agent",
    steeringAcknowledged: props.steeringAcknowledged,
    draft: state.text,
    canSend,
    isBlocked,
    isShellCommandMode,
    attachmentCount: state.attachments.attachments.length,
    textRef: state.textRef,
    runSend: send.runSend,
    withContext: contextual.withContext,
    handleEnterSend: dispatchers.handleEnterSend,
  });
  return {
    canSend,
    profileChanging,
    ...queue,
    handleSend: dispatchers.handleSend,
    handleSplitAction: dispatchers.handleSplitAction,
    scheduleControl,
    sending: send.sending,
    skillWizard: skillWizard.state,
    canSuggest: skillWizard.canSuggest,
  };
}
