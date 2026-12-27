import { useCallback, useMemo } from "react";
import { useListProjects, type Project } from "@/api/generated";
import {
  mergeRemoteSidebar,
  type MergedRemoteSidebar,
  type RemoteConversation,
  type RemoteSidebarInput,
} from "@/lib/mesh/sidebar-merge";
import {
  useMachineRegistryStore,
  type MachineRegistryState,
} from "@/stores/machine-registry-store";

const NO_PROJECTS: Project[] = [];
const NO_CONVERSATIONS: readonly RemoteConversation[] = [];
/** A client alone in its mesh (or not in one) merges nothing. */
const NOTHING_REMOTE: MergedRemoteSidebar = {
  byLocalProject: new Map(),
  remoteOnlyProjects: [],
  byRowId: new Map(),
  all: NO_CONVERSATIONS,
  placeholders: [],
};

let last: { input: RemoteSidebarInput; result: MergedRemoteSidebar } | null = null;

function sameInput(a: RemoteSidebarInput, b: RemoteSidebarInput): boolean {
  return (
    a.localProjects === b.localProjects &&
    a.peerIds === b.peerIds &&
    a.machines === b.machines &&
    a.snapshots === b.snapshots
  );
}

/** One merge per change, whichever list asks first; each next one reuses unchanged rows. */
function mergeOnce(input: RemoteSidebarInput): MergedRemoteSidebar {
  if (last && sameInput(last.input, input)) return last.result;
  const result = mergeRemoteSidebar(input, last?.result);
  last = { input, result };
  return result;
}

/** Another machine's conversation by its handle, from the latest merge (no subscription). */
export function lookupRemoteConversation(rowId: number): RemoteConversation | undefined {
  return last?.result.byRowId.get(rowId);
}

/**
 * The other machines' projects and conversations merged into this sidebar's
 * (`mergeRemoteSidebar`). Changes only when a machine, its lists or this
 * machine's projects do; never with live status.
 */
export function useRemoteSidebar(): MergedRemoteSidebar {
  const peerIds = useMachineRegistryStore((state) => state.peerIds);
  const machines = useMachineRegistryStore((state) => state.machines);
  const snapshots = useMachineRegistryStore((state) => state.snapshots);
  const { data: localProjects = NO_PROJECTS } = useListProjects();
  return useMemo(
    () =>
      peerIds.length === 0
        ? NOTHING_REMOTE
        : mergeOnce({ localProjects, peerIds, machines, snapshots }),
    [localProjects, machines, peerIds, snapshots],
  );
}

/**
 * Other machines' conversations in one of this machine's projects (same git
 * remote). Subscribed to that project's list alone: the merge keeps an
 * unchanged project's list, so a change elsewhere in the mesh re-renders
 * only the projects it touches.
 */
export function useRemoteProjectConversations(
  localProjectId: number,
): readonly RemoteConversation[] {
  const { data: localProjects = NO_PROJECTS } = useListProjects();
  const select = useCallback(
    (state: MachineRegistryState): readonly RemoteConversation[] =>
      state.peerIds.length === 0
        ? NO_CONVERSATIONS
        : (mergeOnce({
            localProjects,
            peerIds: state.peerIds,
            machines: state.machines,
            snapshots: state.snapshots,
          }).byLocalProject.get(localProjectId) ?? NO_CONVERSATIONS),
    [localProjectId, localProjects],
  );
  return useMachineRegistryStore(select);
}
