/** Application composition between backend status, conversations, and presentation. */
import { scopedToastDescription } from "@/components/ToastScope";
import { noteUserPrompt } from "@/lib/auto-layout/auto-layout-controller";
import { revealAgentDocument } from "@/lib/auto-layout/agent-document-activity";
import { acknowledgeForMe } from "@/stores/for-me-ack";
import { installRemoteSessionSync } from "@/lib/mesh/remote-session-sync";
import { notifyRemoteTransitions } from "@/lib/mesh/remote-notify";
import { installRemoteTransitionsListener } from "@/stores/remote-status-store";
import { handleAppSocketError } from "@/stores/app-socket-errors";
import { resyncPushMaintainedQueries } from "@/stores/app-socket-resync";
import { reconcileQuestionDrafts } from "@/stores/question-drafts";
import { handleAppEnvelope, notifyTransition } from "@/stores/session-status-handlers";
import {
  installSessionStatusEffects,
  useSessionStatusStore,
  type SessionStatusEffects,
} from "@/stores/session-status-store";
import { installSessionPresentationEffects, useWsSessionStore } from "@/stores/ws-session-store";

const statusEffects: SessionStatusEffects = {
  handleEnvelope(domain, action, payload) {
    if (domain === "editor" && action === "file_tree.changed") {
      revealAgentDocument(payload, useSessionStatusStore.getState().bySession);
    }
    if (handleAppSocketError(domain, action, payload)) return;
    handleAppEnvelope(domain, action, payload);
  },
  snapshotApplied(previous, next, previousEpoch, epoch) {
    // A restarted server has a fresh book: restored gates need their notification again.
    const before =
      epoch != null && previousEpoch != null && epoch !== previousEpoch ? {} : previous;
    for (const [id, entry] of Object.entries(next)) {
      if (entry.status === "question" && before[Number(id)]?.status !== "question") {
        notifyTransition(entry.featureId, before[Number(id)]?.status, entry.status);
      }
    }
    reconcileQuestionDrafts(previous, next);
    useWsSessionStore.getState().syncSessionStatuses(previous, next);
  },
  updateApplied(previous, result) {
    if (result.next) reconcileQuestionDrafts(previous, result.next);
    if (
      result.entry &&
      result.sessionId != null &&
      (result.next || result.entry.status !== "idle")
    ) {
      useWsSessionStore
        .getState()
        .syncSessionStatuses(previous, result.next ?? previous, result.sessionId);
    }
    if (result.featureId != null && result.nextStatus) {
      notifyTransition(result.featureId, result.prevStatus, result.nextStatus, result.failed);
    }
  },
};

/**
 * Events emitted while the app socket was down are lost: each reconnect (not
 * the first connection) refetches the caches they maintain. The epoch moves
 * as the socket opens, before it re-subscribes; the refetch waits for that
 * to finish so nothing emitted in between is missed.
 */
function resyncOnReconnect(): () => void {
  return useSessionStatusStore.subscribe((state, previous) => {
    if (state.connectionEpoch === previous.connectionEpoch || previous.connectionEpoch === 0)
      return;
    queueMicrotask(resyncPushMaintainedQueries);
  });
}

/** Install before mounting any consumer or connecting either WebSocket. */
export function installSessionIntegration(): () => void {
  const removeStatusEffects = installSessionStatusEffects(statusEffects);
  const removeReconnectResync = resyncOnReconnect();
  const removeRemoteSessionSync = installRemoteSessionSync();
  const removeRemoteNotify = installRemoteTransitionsListener(notifyRemoteTransitions);
  let removePresentationEffects: () => void;
  try {
    removePresentationEffects = installSessionPresentationEffects({
      describeError: (featureId, detail) => scopedToastDescription({ featureId }, detail),
      onUserPromptDispatched(featureId) {
        noteUserPrompt(featureId);
        acknowledgeForMe(featureId);
      },
    });
  } catch (error) {
    removeRemoteNotify();
    removeRemoteSessionSync();
    removeReconnectResync();
    removeStatusEffects();
    throw error;
  }
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    removeRemoteNotify();
    removeRemoteSessionSync();
    removeReconnectResync();
    useSessionStatusStore.getState().disconnect();
    const sessions = useWsSessionStore.getState();
    for (const sessionId of Object.keys(sessions.sessions)) sessions.release(sessionId);
    removePresentationEffects();
    removeStatusEffects();
  };
}

/** Own integration and React root together so HMR/unmount cannot leave stale callbacks. */
export function mountSessionApplication(mount: () => () => void): () => void {
  const disposeIntegration = installSessionIntegration();
  let unmount: () => void;
  try {
    unmount = mount();
  } catch (error) {
    disposeIntegration();
    throw error;
  }
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    try {
      unmount();
    } finally {
      disposeIntegration();
    }
  };
}
