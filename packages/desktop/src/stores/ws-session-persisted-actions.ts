import { upsertPendingPermission } from "@/lib/pending-permission-queue";
import { snapshotHistoryGaps } from "./ws-history-gaps";
import { parseAskUserQuestions } from "@/lib/agent-question-parser";
import type { AgentQuestion } from "@/types/agent-question";
import type { PendingPermission } from "@/types/agent-permission";
import { blocksPatchWithDerived, parseTodosFromBlocks } from "./ws-message-processing";
import type { StoreAccessors } from "./ws-envelope-types";
import { parsePermissionPayload } from "./ws-envelope-payload";
import { trimTailPromptTurnBoundary } from "./ws-pending-prompts";
import { type PersistedStatePayload, type SessionEntry, updateSession } from "./ws-session-types";
import { transitionTurn } from "./ws-turn-lifecycle";
import { parseAccessMode } from "@/types/access-mode";
import { mergeCanonicalBlocks, orderPendingPrompts } from "./ws-user-message-reconciliation";

interface DecodedQuestion {
  questions: AgentQuestion[];
  toolInput: Record<string, unknown>;
  requestId: string;
}

// `pending_permission` and `pending_questions` are filtered by tool_name so a
// payload mis-routed into the wrong column (or stored under a tool the other
// gate owns) doesn't double-render. A persisted plan gate is not hydrated from
// here: `session.init` re-sends it as a live `permission.request`, and the
// backend answers it even when its agent process is gone.
function decodeSnapshotPermission(value: unknown): PendingPermission | null {
  const parsed = parsePermissionPayload(value);
  if (!parsed?.request_id || !parsed.tool_name) return null;
  if (parsed.tool_name === "ExitPlanMode" || parsed.tool_name === "AskUserQuestion") return null;
  return {
    toolName: parsed.tool_name,
    input: parsed.tool_input,
    description: parsed.description ?? "",
    pattern: parsed.pattern ?? "",
    preview: parsed.preview,
    options: parsed.options,
    requestId: parsed.request_id,
  };
}

function decodeSnapshotQuestion(value: unknown): DecodedQuestion | null {
  const parsed = parsePermissionPayload(value);
  if (!parsed?.request_id) return null;
  const questions = parseAskUserQuestions(parsed.tool_input);
  if (questions.length === 0) return null;
  return { questions, toolInput: parsed.tool_input, requestId: parsed.request_id };
}

interface SessionMetaPatchOptions {
  payload: PersistedStatePayload;
  existing: SessionEntry | undefined;
  lifecycleWithPendingGate: PersistedStatePayload["lifecycle"];
  shouldPreservePromptLifecycle: boolean;
  permissionQueuePatch: ReturnType<typeof upsertPendingPermission> | null;
  decodedQuestion: DecodedQuestion | null;
  restoredRequestId: string;
}

function buildSessionMetaPatch(options: SessionMetaPatchOptions): Partial<SessionEntry> {
  const {
    payload,
    existing,
    lifecycleWithPendingGate,
    shouldPreservePromptLifecycle,
    permissionQueuePatch,
    decodedQuestion,
    restoredRequestId,
  } = options;
  // Race guard: a live WS `initialized` envelope can confirm the selection
  // before this REST snapshot resolves; once a serverSessionId is set, the
  // live value is always fresher, so a stale snapshot must never clobber it.
  const canHydrateSelection = !existing?.serverSessionId;
  const resolvedSelection = payload.currentSelection
    ? payload.currentSelection
    : payload.currentProviderId && payload.currentModelId
      ? { providerId: payload.currentProviderId, modelId: payload.currentModelId }
      : undefined;
  return {
    persistedLoaded: true,
    historyLoadFailure: null,
    // Keep already-filled gaps when merging into an already-hydrated session so
    // a snapshot cannot reintroduce gaps over loaded history.
    ...(existing?.persistedLoaded && existing.blocks.length > 0
      ? {}
      : {
          historyGaps: snapshotHistoryGaps({
            blocks: payload.blocks,
            hasMore: payload.hasMore ?? false,
            oldestMessageId: payload.oldestMessageId ?? null,
          }),
        }),
    lastAppliedMessageId: payload.maxMessageId ?? null,
    lastAppliedContentRevision: payload.maxContentRevision ?? null,
    featureId: payload.featureId ?? null,
    sessionDbId: payload.sessionDbId ?? null,
    lifecycle:
      shouldPreservePromptLifecycle && existing ? existing.lifecycle : lifecycleWithPendingGate,
    ...(canHydrateSelection && resolvedSelection ? { currentSelection: resolvedSelection } : {}),
    ...(payload.currentProfile ? { currentProfile: payload.currentProfile } : {}),
    ...(payload.permissionMode ? { permissionMode: payload.permissionMode } : {}),
    ...(payload.accessMode ? { accessMode: parseAccessMode(payload.accessMode) } : {}),
    ...(payload.runtimeSessionId ? { runtimeSessionId: payload.runtimeSessionId } : {}),
    ...(payload.contextUsage !== undefined ? { contextUsage: payload.contextUsage } : {}),
    ...(payload.hasFileChanges !== undefined ? { hasFileChanges: payload.hasFileChanges } : {}),
    ...(permissionQueuePatch ?? {}),
    ...(decodedQuestion
      ? {
          pendingQuestions: decodedQuestion.questions,
          pendingQuestionToolInput: decodedQuestion.toolInput,
        }
      : {}),
    ...(restoredRequestId !== "" ? { pendingRequestId: restoredRequestId } : {}),
  };
}

export function applyPersistedState(
  ctx: StoreAccessors,
  sessionId: string,
  payload: PersistedStatePayload,
): void {
  const {
    blocks,
    lifecycle,
    pendingPermission: pendingPermissionSnapshot,
    pendingQuestions: pendingQuestionsSnapshot,
  } = payload;

  const existing = ctx.get().sessions[sessionId];

  // Race guard: a live `permission.request` envelope can arrive before the
  // REST snapshot resolves; the live state is always fresher.
  const canHydrateFromSnapshot = (existing?.pendingRequestId ?? "") === "";
  const decodedPermission =
    canHydrateFromSnapshot && pendingPermissionSnapshot != null
      ? decodeSnapshotPermission(pendingPermissionSnapshot)
      : null;
  const decodedQuestion =
    canHydrateFromSnapshot && pendingQuestionsSnapshot != null
      ? decodeSnapshotQuestion(pendingQuestionsSnapshot)
      : null;

  let lifecycleWithPendingGate = lifecycle;
  if (decodedPermission) {
    lifecycleWithPendingGate = transitionTurn(lifecycle, { type: "permission_requested" });
  } else if (decodedQuestion) {
    lifecycleWithPendingGate = transitionTurn(lifecycle, { type: "question_requested" });
  }

  const permissionQueuePatch = decodedPermission
    ? upsertPendingPermission(
        existing ?? { pendingPermission: null, pendingPermissionQueue: [] },
        decodedPermission,
      )
    : null;

  const restoredRequestId = decodedPermission?.requestId
    ? decodedPermission.requestId
    : decodedQuestion
      ? decodedQuestion.requestId
      : "";

  const tailPromptBoundary =
    existing && existing.blocks.length > 0 ? trimTailPromptTurnBoundary(existing.blocks) : null;
  const shouldPreservePromptLifecycle =
    tailPromptBoundary?.shouldTrim === true &&
    lifecycleWithPendingGate.phase === "terminal" &&
    lifecycleWithPendingGate.reason === "completed";
  const sessionMetaPatch = buildSessionMetaPatch({
    payload,
    existing,
    lifecycleWithPendingGate,
    shouldPreservePromptLifecycle,
    permissionQueuePatch,
    decodedQuestion,
    restoredRequestId,
  });

  if (existing && existing.blocks.length > 0) {
    const liveBlocks = tailPromptBoundary?.blocks ?? existing.blocks;
    const mergedBlocks = mergeCanonicalBlocks(
      liveBlocks,
      blocks,
      existing.promptReceiptsAtSubmission,
    );
    const todos = parseTodosFromBlocks(mergedBlocks);
    ctx.set(
      updateSession(ctx.get(), sessionId, {
        ...sessionMetaPatch,
        ...(mergedBlocks !== existing.blocks
          ? blocksPatchWithDerived(existing.streamingState, mergedBlocks)
          : {}),
        ...(todos ? { todos } : {}),
      }),
    );
    return;
  }

  const orderedBlocks = orderPendingPrompts(blocks, existing?.promptReceiptsAtSubmission);
  const todos = parseTodosFromBlocks(orderedBlocks);
  const session = ctx.getSession(sessionId);

  ctx.set(
    updateSession(ctx.get(), sessionId, {
      ...sessionMetaPatch,
      // Empty sessions start fresh; the merge branch above keeps the existing
      // prepend offset so Virtuoso's `firstItemIndex` does not jump.
      historyPrependDisplayOffset: 0,
      ...blocksPatchWithDerived(session.streamingState, orderedBlocks),
      ...(todos ? { todos } : {}),
    }),
  );
}
