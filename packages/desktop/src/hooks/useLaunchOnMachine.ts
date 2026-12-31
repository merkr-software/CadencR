import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { toast } from "@/lib/toast";
import { setFeatureSetting, type PlacementSummary } from "@/api/generated";
import { locationFeatureId } from "@/hooks/useRouteFeatureIds";
import { toastError } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import { launchOnMachine, type FirstPromptPayload } from "@/lib/mesh/launch-on-machine";
import type { LaunchPlan } from "@/lib/mesh/launch-plan";
import { keepPlacementSummary } from "@/lib/mesh/placement";
import { queueOnMachine } from "@/lib/mesh/queue-launch";
import { useOpenRemoteConversation } from "@/lib/mesh/remote-conversation-route";
import { machineDisplayName, useMachineRegistryStore } from "@/stores/machine-registry-store";
import { trackFeature } from "@/lib/feature-usage";

/**
 * The first prompt's detour to another machine, as its plan (`planLaunch`,
 * resolved right before sending) says: on another machine the conversation
 * starts there (`launchOnMachine`) and this resolves `true` once it is open;
 * `false` sends it here as usual. A machine picked while offline gets the prompt through the launch
 * queue: the empty conversation here goes and the project's home opens, the
 * sidebar showing the waiting launch. Stable: it reads the pick at send time. The conversation opens only
 * if its composer is still the one on screen; otherwise a toast stays until
 * it is opened: its first prompt is sent when its view binds.
 */
export function useLaunchOnMachine(
  featureId: number,
  projectId: number,
): (plan: LaunchPlan, payload: FirstPromptPayload) => Promise<boolean> {
  const queryClient = useQueryClient();
  const router = useRouter();
  const openRemote = useOpenRemoteConversation();
  return useCallback(
    async (plan, payload) => {
      if (plan.kind === "here") {
        if (plan.placement) keepLocalPlacement(featureId, plan.placement);
        return false;
      }
      if (plan.kind === "queue") {
        const machine = machineDisplayName(useMachineRegistryStore.getState(), plan.nodeId);
        try {
          await queueOnMachine(plan.nodeId, payload, {
            featureId,
            projectId,
            queryClient,
            machineName: machine,
          });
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
            { projectId, featureId },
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
          { scope: { projectId, featureId } },
        );
        return true;
      }
      await launchOnMachine(plan.nodeId, payload, {
        featureId,
        projectId,
        queryClient,
        placement: plan.placement,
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
              scope: { projectId, featureId },
              duration: Infinity,
              action: {
                label: translateUi("common.open", "Open"),
                onClick: () => openRemote(conversation),
              },
            },
          );
        },
      });
      trackFeature("machine_launch");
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
