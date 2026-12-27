import { useMemo } from "react";
import type { AgentPromptBarProps } from "@/components/agent-prompt-bar-types";
import { useMachinePromptDraft } from "@/hooks/useMachinePromptDraft";
import { usePromptDraft, type UsePromptDraftResult } from "@/hooks/usePromptDraft";
import { promptQueueTargetFor, type PromptQueueTarget } from "@/lib/prompt-queue";
import { composerKeyFor, machineComposerKey } from "@/stores/composer-context-store";

interface ComposerIdentity {
  draft: UsePromptDraftResult;
  /** Whose draft the composer restores: the conversation, or another machine's row handle. */
  draftOwnerId: number | undefined;
  /** The context tray's key (`composer-context-store`). */
  composerKey: string;
  /** Where a follow-up is queued while the agent works, if anywhere. */
  queueTarget: PromptQueueTarget | null;
}

/**
 * What a composer keeps per conversation: its draft, context tray and prompt
 * queue. A conversation of another machine (`machineConversation`) keys them
 * by machine and uuid, and queues on that machine.
 */
export function useComposerIdentity(props: AgentPromptBarProps): ComposerIdentity {
  const machine = props.machineConversation;
  const featureDraft = usePromptDraft({ featureId: machine ? undefined : props.featureId });
  const machineDraft = useMachinePromptDraft(machine);
  const queueTarget = useMemo(
    () => promptQueueTargetFor(props.wsSessionId, props.sessionId, props.machineSessionId),
    [props.machineSessionId, props.sessionId, props.wsSessionId],
  );
  if (machine) {
    return {
      draft: machineDraft,
      draftOwnerId: machineDraft.draftFeatureId ?? undefined,
      composerKey: machineComposerKey(machine),
      queueTarget,
    };
  }
  return {
    draft: featureDraft,
    draftOwnerId: props.featureId,
    composerKey: composerKeyFor(props.featureId),
    queueTarget,
  };
}
