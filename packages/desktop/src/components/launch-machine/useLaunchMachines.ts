import { useMemo } from "react";
import { useGetProjectSettings, useListMeshNodes, useListProjects } from "@/api/generated";
import { usePlacement, type PlacementState } from "@/hooks/usePlacement";
import {
  launchMachineChoices,
  projectHasOrigin,
  selectedLaunchChoice,
  type LaunchMachineChoice,
} from "@/lib/mesh/launch-machine-choices";
import { hasPreferredMachine } from "@/lib/mesh/placement";
import { useLaunchMachineStore } from "@/stores/launch-machine-store";
import { useMachineRegistryStore } from "@/stores/machine-registry-store";

/** Capabilities move when a machine probes again: a picker opened later reads them again. */
const NODES_STALE_MS = 15_000;

export interface LaunchMachines {
  /** Other machines are paired: the picker shows. */
  available: boolean;
  choices: readonly LaunchMachineChoice[];
  /** The picked machine, else this machine (the page's machine on a phone); unused while Auto. */
  selected: LaunchMachineChoice | undefined;
  /** Auto chooses: picked, or the default of a project with a preferred machine. */
  auto: boolean;
  placement: PlacementState;
  /** A start runs: the pick holds until it ends. */
  busy: boolean;
  capabilitiesError: boolean;
}

/**
 * The machines a new conversation of this project can start on, and the one
 * picked. Their capabilities are read only while the menu is open or another
 * machine is picked (its provider hint), not by every new conversation; Auto
 * asks the service while it is the target or the menu is open.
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
  const pinned = useGetProjectSettings(projectId, {
    query: {
      enabled: available && projectId > 0,
      select: hasPreferredMachine,
    },
  }).data;
  const auto = available && (target ? target.kind === "auto" : pinned === true);
  const pickedNode = target?.kind === "machine" ? target.nodeId : undefined;
  const peerPicked = pickedNode !== undefined && pickedNode !== selfId;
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
  const placement = usePlacement(projectId, providerId, available && (auto || menuOpen));
  const busy = useLaunchMachineStore((state) => state.starts[featureId]?.status === "running");
  const answer = placement.status === "ready" ? placement.answer : undefined;
  return useMemo(() => {
    const choices = launchMachineChoices({
      selfId,
      peerIds,
      machines,
      nodes: nodes.data,
      hasOrigin: hasOrigin ?? false,
      providerId,
      placement: answer,
    });
    return {
      available,
      choices,
      selected: selectedLaunchChoice(choices, pickedNode, selfId),
      auto,
      placement,
      busy,
      capabilitiesError: nodes.isError,
    };
  }, [
    auto,
    available,
    busy,
    hasOrigin,
    machines,
    nodes.data,
    nodes.isError,
    peerIds,
    pickedNode,
    answer,
    placement,
    providerId,
    selfId,
  ]);
}
