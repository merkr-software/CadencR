import { translateUi } from "@/lib/i18n/ui";
import { sessionToastScope } from "@/lib/ws-session-id";
import { toast } from "@/lib/toast";

import { getListFeaturesQueryKey } from "@/api/generated";
import { apiErrorMessage } from "@/lib/api-errors";
import { queryClient } from "@/lib/queryClient";
import { refreshRowSummary } from "@/lib/row-summary-refresh";
import { createFork, createRewind, type WsEnvelope } from "@/lib/ws-envelope";

import type { AgentBlockData } from "@/types/agent-block";
import { blocksPatchWithDerived } from "./ws-block-mutations";
import type { StreamingState } from "./ws-message-processing";
import { showBranchFailure } from "./ws-session-branch-errors";
import { isRecord } from "./ws-message-processing";
import { fetchSessionAgentState } from "./ws-session-targets";
import { sameTranscript, updateSession, type WsSessionStore } from "./ws-session-types";
import { savedTodosOf, todosPatch } from "./ws-task-todos";
import { blockMessageDbId } from "./ws-user-message-reconciliation";

/**
 * Rewind / Fork dispatch + reply handling. The originating client drives the
 * full UX through a request-response (`sendRequest`); other devices react to
 * the ref-less broadcast in `ws-envelope-handler`. No optimistic updates — the
 * store mutates only on the backend's confirmation.
 */
export interface BranchDeps {
  get: () => WsSessionStore;
  set: (partial: Partial<WsSessionStore>) => void;
  sendRequest: (sessionId: string, envelope: WsEnvelope, timeoutMs?: number) => Promise<unknown>;
}

/**
 * A rewind or fork starts the provider's CLI to cut its history (and a rewind
 * may restore a code checkpoint), which takes well over the default reply
 * timeout on a loaded machine. A reply that came after the timeout used to be
 * taken for the turn's own failure.
 */
export const BRANCH_REPLY_TIMEOUT_MS = 120_000;

let forkNonce = 0;

function branchError(reply: Record<string, unknown>): { code: string; message: string } | null {
  return typeof reply.code === "string" && typeof reply.message === "string"
    ? { code: reply.code, message: reply.message }
    : null;
}

function isNeedsConfirm(reply: Record<string, unknown>): boolean {
  return reply.kind === "rewind" && typeof reply.reason === "string";
}

export async function rewindToMessage(
  deps: BranchDeps,
  sessionId: string,
  messageId: number,
  confirmDiscard = false,
): Promise<void> {
  const session = deps.get().sessions[sessionId];
  if (!session) return;
  const toastId = `branch-${sessionId}`;
  toast.loading(translateUi("conversation.rewind.loading", "Rewinding…"), {
    scope: sessionToastScope(sessionId),
    id: toastId,
  });

  const reply = await deps.sendRequest(
    sessionId,
    createRewind(session.serverSessionId, messageId, { confirmDiscard }),
    BRANCH_REPLY_TIMEOUT_MS,
  );
  if (!isRecord(reply)) {
    toast.error(translateUi("conversation.rewind.timeout", "Rewind failed or timed out."), {
      id: toastId,
    });
    return;
  }
  const failure = branchError(reply);
  if (failure) {
    showBranchFailure("rewind", toastId, failure, session.currentSelection?.providerId);
    return;
  }
  if (isNeedsConfirm(reply)) {
    toast.dismiss(toastId);
    deps.set({
      branchConfirm: { sessionId, messageId, kind: "rewind", reason: String(reply.reason) },
    });
    return;
  }

  applyRewind(deps.get, deps.set, sessionId, messageId);
  deps.set({
    composerPrefill: {
      sessionId,
      text: typeof reply.draftText === "string" ? reply.draftText : "",
    },
  });
  // A checkpoint that existed but failed to restore is distinct from one that
  // never existed — surface the failure rather than the benign "no checkpoint".
  const codeRestoreError =
    typeof reply.codeRestoreError === "string" && reply.codeRestoreError.length > 0
      ? reply.codeRestoreError
      : null;
  if (codeRestoreError) {
    toast.warning(
      translateUi("conversation.rewind.restoreFailed", "Rewound, but restoring the code failed."),
      { id: toastId, description: codeRestoreError },
    );
  } else {
    toast.success(translateUi("conversation.rewind.success", "Rewound — edit and re-send."), {
      id: toastId,
      description:
        reply.codeRestored === true
          ? translateUi("conversation.rewind.codeAndHistory", "Code and conversation rewound.")
          : translateUi(
              "conversation.rewind.historyOnly",
              "Conversation rewound (no code checkpoint for this message).",
            ),
    });
  }
}

export async function forkFromMessage(
  deps: BranchDeps,
  sessionId: string,
  messageId: number,
): Promise<void> {
  const session = deps.get().sessions[sessionId];
  if (!session) return;
  const toastId = `branch-${sessionId}`;
  toast.loading(translateUi("conversation.fork.loading", "Forking…"), {
    scope: sessionToastScope(sessionId),
    id: toastId,
  });

  const reply = await deps.sendRequest(
    sessionId,
    createFork(session.serverSessionId, messageId),
    BRANCH_REPLY_TIMEOUT_MS,
  );
  if (!isRecord(reply)) {
    toast.error(translateUi("conversation.fork.timeout", "Fork failed or timed out."), {
      id: toastId,
    });
    return;
  }
  const failure = branchError(reply);
  if (failure) {
    showBranchFailure("fork", toastId, failure, session.currentSelection?.providerId);
    return;
  }

  const newFeatureId = typeof reply.newFeatureId === "number" ? reply.newFeatureId : null;
  const projectId = typeof reply.projectId === "number" ? reply.projectId : null;
  if (newFeatureId == null || projectId == null) {
    toast.error(
      translateUi("conversation.fork.missingConversation", "Fork did not return a new feature."),
      { id: toastId },
    );
    return;
  }

  // Surface the new feature in every sidebar, then navigate this client to it.
  // (Other devices learn about it via the `feature.created` broadcast.)
  void queryClient.invalidateQueries({
    queryKey: getListFeaturesQueryKey({ project_id: projectId }),
  });
  deps.set({
    forkNavigation: { sessionId, projectId, featureId: newFeatureId, nonce: ++forkNonce },
  });

  toast.success(translateUi("conversation.fork.success", "Forked into a new session."), {
    id: toastId,
    description: translateUi(
      "conversation.fork.opening",
      "Opening the fork — your message is waiting as a draft.",
    ),
  });
}

export function resolveBranchConfirm(deps: BranchDeps, confirmed: boolean): void {
  const pending = deps.get().branchConfirm;
  deps.set({ branchConfirm: null });
  if (!pending || !confirmed) return;
  if (pending.kind === "rewind") {
    void rewindToMessage(deps, pending.sessionId, pending.messageId, true);
  }
}

/**
 * Show a confirmed rewind: the transcript stops before the cut, and the todo
 * list goes back to what it was there. Shared by the originating client and
 * the other-device broadcast handler.
 */
export function applyRewind(
  get: () => WsSessionStore,
  set: (partial: Partial<WsSessionStore>) => void,
  sessionId: string,
  messageId: number,
): void {
  truncateBlocksAtMessage(get, set, sessionId, messageId);
  // It answered a turn that is gone, even where the cut was never loaded.
  set(updateSession(get(), sessionId, { promptSuggestion: null }));
  void reloadTodos(get, set, sessionId);
}

/** The last todo read of each transcript: an earlier one still in flight is dropped. */
const todoReads = new WeakMap<StreamingState, symbol>();

/**
 * Read the todo list again from the service. The one held may count calls the
 * rewind deleted, and the loaded blocks alone miss the tasks created earlier.
 * Every message held when the read starts is in the list it returns, or was
 * deleted: this view keeps deleted ones when it never loaded the cut. So only
 * the calls that arrive later are replayed over it.
 */
async function reloadTodos(
  get: () => WsSessionStore,
  set: (partial: Partial<WsSessionStore>) => void,
  sessionId: string,
): Promise<void> {
  const session = get().sessions[sessionId];
  if (!session?.featureId || !session.sessionDbId) return;
  const { featureId, sessionDbId, streamingState } = session;
  const read = Symbol();
  todoReads.set(streamingState, read);
  const superseded = () => todoReads.get(streamingState) !== read;
  const fromMessageId = newestMessageId(session.blocks) + 1;
  try {
    const state = await fetchSessionAgentState(sessionId, featureId, {
      session: sessionDbId,
      limit: 1,
    });
    const saved = state.sessions.find((candidate) => candidate.sessionDbId === sessionDbId);
    const current = get().sessions[sessionId];
    if (!saved || superseded() || !sameTranscript(current, session)) return;
    const savedTodos = savedTodosOf({ todos: saved.todos ?? [], oldestMessageId: fromMessageId });
    set(
      updateSession(get(), sessionId, {
        savedTodos,
        ...todosPatch(current.todos, current.blocks, savedTodos),
      }),
    );
    refreshRowSummary(sessionId, featureId);
  } catch (error) {
    if (superseded()) return;
    toast.error(
      translateUi(
        "conversation.rewind.todosNotRead",
        "Rewound, but the todo list couldn't be updated.",
      ),
      { scope: sessionToastScope(sessionId), description: apiErrorMessage(error, "") || undefined },
    );
  }
}

function newestMessageId(blocks: AgentBlockData[]): number {
  return blocks.reduce(
    (newest, block) =>
      Math.max(newest, blockMessageDbId(block) ?? 0, newestMessageId(block.childBlocks ?? [])),
    0,
  );
}

/**
 * Drop the cut message block and everything after it, recomputing the derived
 * `rootBlocks` / `toolResultMap`.
 *
 * We locate the cut block by its canonical `messageDbId` (also encoded in the
 * normal `msg-<id>` key) and keep every
 * block *before* it. Index slicing (not an `id < messageId` filter) is
 * essential: earlier streaming blocks can still be id-less, and a numeric
 * filter would drop them all, wiping
 * preceding turns from the view even though the backend preserves them.
 */
export function truncateBlocksAtMessage(
  get: () => WsSessionStore,
  set: (partial: Partial<WsSessionStore>) => void,
  sessionId: string,
  messageId: number,
): void {
  const session = get().sessions[sessionId];
  if (!session) return;
  const cutIndex = session.blocks.findIndex((block) => blockMessageDbId(block) === messageId);
  if (cutIndex === -1) return; // cut block not in this view; a reload reconciles it
  const keep = session.blocks.slice(0, cutIndex);
  if (keep.length === session.blocks.length) return;
  set(updateSession(get(), sessionId, blocksPatchWithDerived(session.streamingState, keep)));
}
