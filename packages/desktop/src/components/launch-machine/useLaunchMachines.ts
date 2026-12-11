import { useMemo } from "react";
import { useListMeshNodes, useListProjects } from "@/api/generated";
import {
  launchMachineChoices,
  projectHasOrigin,
  selectedLaunchChoice,
  type LaunchMachineChoice,
} from "@/lib/mesh/launch-machine-choices";
import { useLaunchMachineStore } from "@/stores/launch-machine-store";
import { useMachineRegistryStore } from "@/stores/machine-registry-store";

/** Capabilities move when a machine probes again: a picker opened later reads them again. */
const NODES_STALE_MS = 15_000;

export interface LaunchMachines {
  /** Other machines are paired: the picker shows. */
  available: boolean;
  choices: readonly LaunchMachineChoice[];
  /** The pick, else this machine (the page's machine on a phone). */
  selected: LaunchMachineChoice | undefined;
  /** A start runs: the pick holds until it ends. */
  busy: boolean;
  capabilitiesError: boolean;
}

/**
 * The machines a new conversation of this project can start on, and the one
 * picked. Their capabilities are read only while the menu is open or another
 * machine is picked (its provider hint), not by every new conversation.
 */
export function useLaunchMachines(
  featureId: number,
  projectId: number,
  providerId: string | null,
  menuOpen: boolean,
): LaunchMachines {
  const selfId = useMachineRegistryStore((state) => state.selfId);
  const peerIds = useMachineRegistryStore((state) => state.peerIds);
  const machines = useMachineRegistryStore((state) => state.machines);
  const available = peerIds.length > 0;
  const target = useLaunchMachineStore((state) => state.targets[featureId]);
  const peerPicked = target !== undefined && target.nodeId !== selfId;
  const nodes = useListMeshNodes({
    query: { enabled: available && (menuOpen || peerPicked), staleTime: NODES_STALE_MS },
  });
  const hasOrigin = useListProjects({
    query: {
      enabled: available,
      select: (projects) =>
        projectHasOrigin(projects.find((candidate) => candidate.id === projectId)),
    },
  }).data;
  const busy = useLaunchMachineStore((state) => state.starts[featureId]?.status === "running");
  return useMemo(() => {
    const choices = launchMachineChoices({
      selfId,
      peerIds,
      machines,
      nodes: nodes.data,
      hasOrigin: hasOrigin ?? false,
      providerId,
    });
    return {
      available,
      choices,
      selected: selectedLaunchChoice(choices, target?.nodeId, selfId),
      busy,
      capabilitiesError: nodes.isError,
    };
  }, [
    available,
    busy,
    hasOrigin,
    machines,
    nodes.data,
    nodes.isError,
    peerIds,
    providerId,
    selfId,
    target,
  ]);
}
