import { useCallback } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useShallow } from "zustand/react/shallow";
import { useGetFeature, type Feature } from "@/api/generated";
import { navigateToFeatureIdOrHome } from "@/components/project-feature-navigation";
import { useMachineScope } from "@/lib/mesh/machine-scope";
import { useOpenRemoteConversation } from "@/lib/mesh/remote-conversation-route";
import { useMachineRegistryStore } from "@/stores/machine-registry-store";
import { useRemoteStatusStore } from "@/stores/remote-status-store";
import { featureStatusIn, useFeatureStatus } from "@/stores/session-status-selectors";
import { useSessionStatusStore, type SessionStatusEntry } from "@/stores/session-status-store";
import type { LiveAgentStatus, PendingKind } from "@/types/agent";

/**
 * A conversation a transcript block names by id. In a conversation shown from
 * another machine (`useMachineScope`), the id is that machine's: it is read
 * from that machine's list and opens there, never looked up here.
 */
export interface ScopedFeature {
  feature: Feature | undefined;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  /** Opens it; null when it can't be (no project known here, or not listed there). */
  open: (() => void) | null;
  /** The machine it lives on, or null for this one. */
  machine: string | null;
}

/**
 * `fallbackProjectId` opens a local conversation not loaded yet (the block's
 * envelope may carry it); `enabled: false` reads nothing locally. A block that
 * only needs to open what it already names uses `useOpenScopedFeature`.
 */
export function useScopedFeature(
  featureId: number,
  { enabled = true, fallbackProjectId }: { enabled?: boolean; fallbackProjectId?: number } = {},
): ScopedFeature {
  const machine = useMachineScope();
  const local = useGetFeature(featureId, { query: { enabled: enabled && machine === null } });
  const listed = useListedFeature(machine, featureId);
  const open = useOpenScopedFeature(featureId, local.data?.project_id ?? fallbackProjectId);
  if (machine) {
    return { feature: listed, isLoading: false, isError: false, error: null, open, machine };
  }
  return {
    feature: local.data,
    isLoading: local.isLoading,
    isError: local.isError,
    error: local.error,
    open,
    machine: null,
  };
}

function useListedFeature(machine: string | null, featureId: number): Feature | undefined {
  return useMachineRegistryStore((state) =>
    machine ? state.snapshots[machine]?.features.find((item) => item.id === featureId) : undefined,
  );
}

/**
 * Opens a conversation a block already knows (nothing read): here with its
 * project, or on the scope's machine once its list names it. Null when it
 * can't be opened.
 */
export function useOpenScopedFeature(
  featureId: number,
  projectId: number | undefined,
): (() => void) | null {
  const machine = useMachineScope();
  const navigate = useNavigate();
  const openRemote = useOpenRemoteConversation();
  const uuid = useListedFeature(machine, featureId)?.uuid;
  const openLocal = useCallback(() => {
    if (projectId !== undefined) navigateToFeatureIdOrHome(navigate, projectId, featureId);
  }, [featureId, navigate, projectId]);
  const openThere = useCallback(() => {
    if (machine && uuid) openRemote({ nodeId: machine, uuid });
  }, [machine, openRemote, uuid]);
  if (machine) return uuid ? openThere : null;
  return projectId !== undefined ? openLocal : null;
}

const IDLE = { status: "idle", kind: null } as const;

/** A conversation's live status, from the status book of the machine it lives on. */
export function useScopedFeatureStatus(featureId: number | null | undefined): {
  status: LiveAgentStatus;
  kind: PendingKind | null;
} {
  const machine = useMachineScope();
  const local = useFeatureStatus(machine ? null : featureId);
  const remote = useRemoteStatusStore(
    useShallow((state) => {
      const book = machine ? state.byMachine[machine] : undefined;
      return book && featureId != null ? featureStatusIn(book.bySession, featureId) : IDLE;
    }),
  );
  return machine ? remote : local;
}

/**
 * A session's status entry and whether its book has a snapshot yet, from the
 * machine it lives on.
 */
export function useScopedSessionStatus(
  sessionId: number,
): readonly [SessionStatusEntry | undefined, boolean] {
  const machine = useMachineScope();
  const local = useSessionStatusStore(
    useShallow((state) => [state.bySession[sessionId], state.hasSnapshot] as const),
  );
  const remote = useRemoteStatusStore(
    useShallow((state) => {
      const book = machine ? state.byMachine[machine] : undefined;
      return [book?.bySession[sessionId], book !== undefined] as const;
    }),
  );
  return machine ? remote : local;
}
