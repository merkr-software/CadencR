import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { toast } from "sonner";
import { setFeatureSetting, type PlacementSummary } from "@/api/generated";
import { locationFeatureId } from "@/hooks/useRouteFeatureIds";
import { toastError } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import { resolveAutoForSend, resolveLaunchDestination } from "@/lib/mesh/launch-destination";
import { launchOnMachine, type FirstPromptPayload } from "@/lib/mesh/launch-on-machine";
import { keepPlacementSummary } from "@/lib/mesh/placement";
import { queueOnMachine } from "@/lib/mesh/queue-launch";
import { useOpenRemoteConversation } from "@/lib/mesh/remote-conversation-route";
import { useMachineRegistryStore } from "@/stores/machine-registry-store";

/**
 * The first prompt's detour to another machine: when the composer picked one
 * (or Auto chose one), the conversation starts there (`launchOnMachine`) and
 * this resolves `true` once it is open; `false` sends it here as usual. Auto
 * asks the service again right before sending, for the provider about to be
 * used; when no machine can take it, this rejects and the composer keeps the
 * draft. A machine picked while offline gets the prompt through the launch
 * queue: the empty conversation here goes and the project's home opens, the
 * sidebar showing the waiting launch. Stable: it reads the pick at send time. The conversation opens only
 * if its composer is still the one on screen; otherwise a toast stays until
 * it is opened: its first prompt is sent when its view binds.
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
      const destination = await resolveLaunchDestination(queryClient, featureId, projectId);
      if (destination.kind === "here") return false;
      if (destination.kind === "queue") {
        const machine =
          useMachineRegistryStore.getState().machines[destination.nodeId]?.name ??
          destination.nodeId;
        try {
          await queueOnMachine(destination.nodeId, payload, { featureId, projectId, queryClient });
        } catch (error) {
          // The composer keeps the draft; the toast says why.
          toastError(
            error,
            translateUi(
              "mesh.queue.queueFailed",
              "Couldn't queue this conversation for {{machine}}",
              {
                machine,
              },
            ),
          );
          throw error;
        }
        if (locationFeatureId(router.state.location) === featureId) {
          void router.navigate({ to: "/", search: { projectId } });
        }
        toast.success(
          translateUi(
            "mesh.queue.queued",
            "Queued for {{machine}}: the conversation starts there when it is back online",
            { machine },
          ),
        );
        return true;
      }
      let nodeId: string;
      let placement: PlacementSummary | undefined;
      if (destination.kind === "auto") {
        const auto = await resolveAutoForSend(queryClient, {
          projectId,
          providerId: payload.selection?.providerId,
          modelId: payload.selection?.modelId,
        });
        if (auto.nodeId === null) {
          keepLocalPlacement(featureId, auto.summary);
          return false;
        }
        nodeId = auto.nodeId;
        placement = auto.summary;
      } else {
        nodeId = destination.nodeId;
      }
      await launchOnMachine(nodeId, payload, {
        featureId,
        projectId,
        queryClient,
        placement,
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

/**
 * Auto chose this machine: keep why on the conversation, like on another
 * machine. The prompt does not wait for it; a failure warns.
 */
function keepLocalPlacement(featureId: number, summary: PlacementSummary): void {
  void keepPlacementSummary(
    (key, value) => setFeatureSetting(featureId, { key, value }),
    summary,
    translateUi("mesh.placement.notKeptHere", "Why Auto chose this machine was not kept"),
  );
}
