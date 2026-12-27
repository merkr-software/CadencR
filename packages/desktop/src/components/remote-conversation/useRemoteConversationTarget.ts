import { useMemo } from "react";
import type { Feature } from "@/api/generated";
import {
  useMachineRegistryStore,
  type BundleLoad,
  type RegistryMachine,
} from "@/stores/machine-registry-store";

export interface RemoteConversationTarget {
  bundle: BundleLoad;
  /** The machine the route names, once the bundle lists it. */
  machine: RegistryMachine | undefined;
  /** The conversation among that machine's active ones, last time it answered. */
  feature: Feature | undefined;
  /** Its project's folder on that machine: the session's working directory there. */
  projectPath: string | undefined;
  /** The machine answered (or its cached answer was read) at least once. */
  snapshotLoaded: boolean;
}

/**
 * The machine and conversation a remote conversation route names, read from
 * the registry: the machine's own ids (feature, project) come with it, never
 * this machine's.
 */
export function useRemoteConversationTarget(
  nodeId: string,
  uuid: string,
): RemoteConversationTarget {
  const bundle = useMachineRegistryStore((state) => state.bundle);
  const machine = useMachineRegistryStore((state) => state.machines[nodeId]);
  const snapshot = useMachineRegistryStore((state) => state.snapshots[nodeId]);
  return useMemo(() => {
    const feature = snapshot?.features.find((candidate) => candidate.uuid === uuid);
    const project =
      feature === undefined
        ? undefined
        : snapshot?.projects.find((candidate) => candidate.id === feature.project_id);
    return {
      bundle,
      machine: machine?.isSelf ? undefined : machine,
      feature,
      projectPath: project?.path,
      snapshotLoaded: snapshot !== undefined,
    };
  }, [bundle, machine, snapshot, uuid]);
}
