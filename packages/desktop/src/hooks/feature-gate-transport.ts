import { useShallow } from "zustand/react/shallow";
import {
  getPendingGate,
  respondGate,
  type FeaturePendingGateResponse,
  type FeatureRespondGateRequest,
  type FeatureRespondGateResponse,
} from "@/api/generated";
import { lookupRemoteConversation } from "@/hooks/useRemoteSidebar";
import { isNotFound } from "@/lib/api-errors";
import { getMachinePendingGate, respondMachineGate } from "@/lib/mesh/machine-api";
import { requireMachineClient } from "@/lib/mesh/machine-registry";
import { isRemoteRowId } from "@/lib/mesh/remote-row-ids";
import { useFeaturePendingRequestId } from "@/stores/pending-gate-popover-selectors";
import { selectRemotePendingRequestId, useRemoteStatusStore } from "@/stores/remote-status-store";
import { useSessionStatusStore } from "@/stores/session-status-store";
import {
  featureStatusIn,
  isFeatureWaiting,
  useFeatureStatus,
} from "@/stores/session-status-selectors";
import type { LiveAgentStatus, PendingKind } from "@/types/agent";

/**
 * Where a sidebar row's open gate is read and answered: this machine's
 * service for its rows; for another machine's row (a negative handle), that
 * machine, with its own feature id and a cache key scoped to it.
 */
export interface FeatureGateTransport {
  /** Prefix of every key of this row's gate queries (what an answer invalidates). */
  keyPrefix: readonly unknown[];
  /** The row can be asked: always here, while its machine answers for a remote row. */
  available: boolean;
  fetch: (signal: AbortSignal) => Promise<FeaturePendingGateResponse | null>;
  respond: (body: FeatureRespondGateRequest) => Promise<FeatureRespondGateResponse>;
}

export function featureGateTransport(featureId: number): FeatureGateTransport {
  if (!isRemoteRowId(featureId)) {
    return {
      keyPrefix: ["/api/features", featureId, "pending-gate"],
      available: true,
      fetch: (signal) => openGateOrNull(() => getPendingGate(featureId, signal)),
      respond: (body) => respondGate(featureId, body),
    };
  }
  const conversation = lookupRemoteConversation(featureId);
  const nodeId = conversation?.nodeId ?? "";
  const remoteId = conversation?.featureId ?? 0;
  return {
    keyPrefix: ["mesh", nodeId, "pending-gate", remoteId],
    available: conversation !== undefined && !conversation.offline,
    fetch: (signal) => getMachinePendingGate(requireMachineClient(nodeId), remoteId, signal),
    respond: (body) => respondMachineGate(requireMachineClient(nodeId), remoteId, body),
  };
}

/**
 * The open gate, or null when none is open: the service answers that with
 * 404 (its documented contract), an ordinary answer rather than a failure. It
 * happens while a restart continuation re-raises the gate a row still shows,
 * or right after the gate was answered.
 */
async function openGateOrNull(
  read: () => Promise<FeaturePendingGateResponse>,
): Promise<FeaturePendingGateResponse | null> {
  try {
    return await read();
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/** The live pending request id of a row: this machine's status book, or its machine's. */
export function useRowPendingRequestId(featureId: number): string | null {
  const remoteRow = isRemoteRowId(featureId);
  const local = useFeaturePendingRequestId(remoteRow ? null : featureId);
  const remote = useRemoteStatusStore((state) => {
    if (!remoteRow) return null;
    const conversation = lookupRemoteConversation(featureId);
    if (!conversation) return null;
    return selectRemotePendingRequestId(state, conversation.nodeId, conversation.featureId);
  });
  return remoteRow ? remote : local;
}

interface RowStatus {
  status: LiveAgentStatus;
  kind: PendingKind | null;
}

const IDLE_ROW: RowStatus = { status: "idle", kind: null };

/**
 * A row's live status and pending kind: this machine's status book for its
 * rows, its machine's for a remote row (idle while that machine is unknown).
 */
export function useRowFeatureStatus(featureId: number | null): RowStatus {
  const remoteRow = featureId !== null && isRemoteRowId(featureId);
  const local = useFeatureStatus(remoteRow ? null : featureId);
  const remote = useRemoteStatusStore(
    useShallow((state): RowStatus => {
      if (!remoteRow) return IDLE_ROW;
      const conversation = lookupRemoteConversation(featureId);
      const book = conversation ? state.byMachine[conversation.nodeId] : undefined;
      if (!conversation || !book) return IDLE_ROW;
      return featureStatusIn(book.bySession, conversation.featureId);
    }),
  );
  return remoteRow ? remote : local;
}

/** Whether a row's conversation awaits the user now (read once, outside render). */
export function rowIsWaiting(featureId: number): boolean {
  if (!isRemoteRowId(featureId)) {
    return isFeatureWaiting(useSessionStatusStore.getState().bySession, featureId);
  }
  const conversation = lookupRemoteConversation(featureId);
  const book = conversation
    ? useRemoteStatusStore.getState().byMachine[conversation.nodeId]
    : undefined;
  return conversation !== undefined && book !== undefined
    ? isFeatureWaiting(book.bySession, conversation.featureId)
    : false;
}
