import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { toast } from "sonner";
import { locationFeatureId } from "@/hooks/useRouteFeatureIds";
import { translateUi } from "@/lib/i18n/ui";
import {
  launchOnMachine,
  launchTargetNode,
  type FirstPromptPayload,
} from "@/lib/mesh/launch-on-machine";
import { useOpenRemoteConversation } from "@/lib/mesh/remote-conversation-route";
import { useMachineRegistryStore } from "@/stores/machine-registry-store";

/**
 * The first prompt's detour to another machine: when the composer picked one,
 * the conversation starts there (`launchOnMachine`) and this resolves `true`
 * once it is open; `false` sends it here as usual. Stable: it reads the pick
 * at send time. The conversation opens only if its composer is still the one
 * on screen; otherwise a toast stays until it is opened: its first prompt is
 * sent when its view binds (from the toast or its sidebar row).
 */
export function useLaunchOnMachine(
  featureId: number,
  projectId: number,
): (payload: FirstPromptPayload) => Promise<boolean> {
  const queryClient = useQueryClient();
  const router = useRouter();
  const openRemote = useOpenRemoteConversation();
  return useCallback(
    async (payload) => {
      const nodeId = launchTargetNode(featureId);
      if (nodeId === null) return false;
      await launchOnMachine(nodeId, payload, {
        featureId,
        projectId,
        queryClient,
        open: async (machineId, uuid) => {
          const conversation = { nodeId: machineId, uuid };
          if (locationFeatureId(router.state.location) === featureId) {
            openRemote(conversation);
            return;
          }
          const machine = useMachineRegistryStore.getState().machines[machineId]?.name ?? machineId;
          toast.success(
            translateUi(
              "mesh.start.readyOn",
              "The conversation is ready on {{machine}}: your prompt is sent when you open it",
              { machine },
            ),
            {
              duration: Infinity,
              action: {
                label: translateUi("common.open", "Open"),
                onClick: () => openRemote(conversation),
              },
            },
          );
        },
      });
      return true;
    },
    [featureId, openRemote, projectId, queryClient, router],
  );
}
