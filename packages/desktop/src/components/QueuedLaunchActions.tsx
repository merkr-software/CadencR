import type { ReactElement, ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Loader2, RotateCw, X } from "lucide-react";
import {
  getListLaunchesQueryKey,
  useCancelLaunch,
  useRetryLaunch,
  type QueuedLaunch,
} from "@/api/generated";
import { mergedRestoredText } from "@/components/agent-prompt-bar-handle";
import { Button } from "@/components/ui/button";
import { readDraft, writeDraft, type MachineConversationRef } from "@/hooks/useMachinePromptDraft";
import { toastError } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { dismissLaunch } from "@/lib/mesh/dismissed-launches";
import { canCancelLaunch, deliveredWithoutPrompt } from "@/lib/mesh/pending-launches";
import { useOpenRemoteConversation } from "@/lib/mesh/remote-conversation-route";
import { useMachineRegistryStore } from "@/stores/machine-registry-store";

const ACTION = "shrink-0 text-muted-foreground hover:text-foreground phone:hit-area";

/** An icon action of a queue row, named by its label. */
export function ActionButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      className={ACTION}
      disabled={disabled}
      onClick={onClick}
      aria-label={label}
      title={label}
    >
      {children}
    </Button>
  );
}

/**
 * The launch's prompt into its conversation's draft there (before what the
 * draft held), so opening the conversation offers it again to send. A draft
 * that already holds it (an earlier Open) keeps it once.
 */
function keepPromptAsDraft(ref: MachineConversationRef, prompt: string): boolean {
  const current = readDraft(ref) ?? "";
  if (current.includes(prompt.trim())) return true;
  return writeDraft(ref, mergedRestoredText(prompt, current));
}

/** A delivered launch whose prompt did not run: open it with that prompt, or dismiss the row. */
function RecoverActions({ launch, machine }: { launch: QueuedLaunch; machine: string }) {
  const { t } = useUiTranslation();
  const openRemote = useOpenRemoteConversation();
  const uuid = launch.delivered_conversation_uuid;
  const open = (): void => {
    if (!uuid) return;
    const ref = { nodeId: launch.target_node_id, uuid };
    if (keepPromptAsDraft(ref, launch.prompt)) openRemote(ref);
  };
  const openLabel = t("mesh.queue.openWithPrompt", "Open on {{machine}} with its prompt to send", {
    machine,
  });
  const dismissLabel = t("mesh.queue.dismiss", "Dismiss");
  return (
    <>
      {uuid ? (
        <ActionButton label={openLabel} onClick={open}>
          <ArrowUpRight className="size-3" aria-hidden />
        </ActionButton>
      ) : null}
      <ActionButton label={dismissLabel} onClick={() => dismissLaunch(launch.uuid)}>
        <X className="size-3" aria-hidden />
      </ActionButton>
    </>
  );
}

/** Retry (a failed launch whose machine is still paired) and Cancel, or the recovery of a delivered one. */
export function LaunchActions({
  launch,
  machine,
}: {
  launch: QueuedLaunch;
  machine: string;
}): ReactElement {
  const { t } = useUiTranslation();
  const queryClient = useQueryClient();
  // An unpaired machine takes nothing more: its failed launch can only be dismissed.
  const paired = useMachineRegistryStore((state) => state.peerIds.includes(launch.target_node_id));
  const scope = { projectId: launch.project_id };
  const settle = {
    onSettled: () => queryClient.invalidateQueries({ queryKey: getListLaunchesQueryKey() }),
  };
  const cancel = useCancelLaunch({
    mutation: {
      ...settle,
      onError: (error) =>
        toastError(error, t("mesh.queue.cancelFailed", "Couldn't cancel it"), scope),
    },
  });
  const retry = useRetryLaunch({
    mutation: {
      ...settle,
      onError: (error) =>
        toastError(error, t("mesh.queue.retryFailed", "Couldn't retry it"), scope),
    },
  });
  if (deliveredWithoutPrompt(launch))
    return (
      <span className="flex h-6 shrink-0 items-center gap-0.5">
        <RecoverActions launch={launch} machine={machine} />
      </span>
    );
  const busy = cancel.isPending || retry.isPending;
  const retryLabel = t("mesh.queue.retry", "Retry on {{machine}}", { machine });
  const cancelLabel = t("mesh.queue.cancel", "Cancel the launch on {{machine}}", { machine });
  return (
    <span className="flex h-6 shrink-0 items-center gap-0.5">
      {launch.state === "failed" && paired ? (
        <ActionButton
          label={retryLabel}
          disabled={busy}
          onClick={() => retry.mutate({ uuid: launch.uuid })}
        >
          {retry.isPending ? (
            <Loader2 className="size-3 animate-spin" aria-hidden />
          ) : (
            <RotateCw className="size-3" aria-hidden />
          )}
        </ActionButton>
      ) : null}
      {canCancelLaunch(launch) ? (
        <ActionButton
          label={cancelLabel}
          disabled={busy}
          onClick={() => cancel.mutate({ uuid: launch.uuid })}
        >
          {cancel.isPending ? (
            <Loader2 className="size-3 animate-spin" aria-hidden />
          ) : (
            <X className="size-3" aria-hidden />
          )}
        </ActionButton>
      ) : null}
    </span>
  );
}
