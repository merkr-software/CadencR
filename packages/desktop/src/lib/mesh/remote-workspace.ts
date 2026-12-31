import { useMemo } from "react";
import { useRouterState } from "@tanstack/react-router";
import { toast } from "@/lib/toast";
import { translateUi } from "@/lib/i18n/ui";
import { parseRemoteConversationPath } from "@/lib/mesh/remote-conversation-route";
import { useMachineRegistryStore } from "@/stores/machine-registry-store";

/**
 * The conversation on screen runs on another machine: which one. The one
 * source every entry point reads (pane tabs, header buttons, palette,
 * shortcuts, row menus) to grey out what acts on this machine.
 */
export interface RemoteWorkspace {
  nodeId: string;
  /** Its name in the registry; null until the device bundle names it. */
  machineName: string | null;
}

/** The remote conversation's machine, or null when the page is not one. */
export function useRemoteWorkspace(): RemoteWorkspace | null {
  const nodeId = useRouterState({
    select: (state) => parseRemoteConversationPath(state.location.pathname)?.nodeId ?? null,
  });
  const machineName = useMachineRegistryStore((state) =>
    nodeId === null ? null : (state.machines[nodeId]?.name ?? null),
  );
  return useMemo(() => (nodeId === null ? null : { nodeId, machineName }), [machineName, nodeId]);
}

function machineLabel(machineName: string | null): string {
  return machineName ?? translateUi("mesh.thisMachine.otherMachine", "the other machine");
}

/** Why an action that works on this machine is greyed out on another machine's conversation. */
export function remoteOnlyReason(machineName: string | null): string {
  return translateUi(
    "mesh.thisMachine.reason",
    "Available on {{machine}}, where this conversation runs",
    { machine: machineLabel(machineName) },
  );
}

/** The same reason, naming the action: what a press or a pick says. */
function remoteOnlyMessage(action: string, machineName: string | null): string {
  return translateUi(
    "mesh.thisMachine.action",
    "{{action}} is available on {{machine}}, where this conversation runs",
    { action, machine: machineLabel(machineName) },
  );
}

/** One toast id: repeated presses replace the message instead of stacking toasts. */
export const REMOTE_ONLY_TOAST_ID = "mesh-remote-only";

/**
 * Says once why nothing opened: a press of a greyed shortcut, a click on a
 * greyed button, a pick of a greyed palette command.
 */
export function notifyRemoteOnly(action: string, machineName: string | null): void {
  toast.info(remoteOnlyMessage(action, machineName), { id: REMOTE_ONLY_TOAST_ID });
}
