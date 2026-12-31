import { CLIENT_TRANSCRIPT_ERRORS } from "@/lib/client-transcript-errors";
import type { SessionEntry } from "./ws-session-types";
import type { PromptSource } from "@/api/generated";
import type { PromptDispatchOptions, WsEnvelope } from "@/lib/ws-envelope";
import { createAccessModeSet, createModeSet, createPromptSend } from "@/lib/ws-envelope";
import type { QueuedPrompt } from "./ws-session-types";
import { blocksPatchWithDerived } from "./ws-block-mutations";
import type { AgentBlockData } from "@/types/agent-block";
import { parsePermissionMode, type PermissionMode } from "@/types/permission-mode";
import { canReplayPermissionMode, providerAcceptsMode } from "@/lib/provider-modes";
import { workspaceProvider } from "@/lib/workspace-provider";
import { providerAccessModeConfig } from "@/lib/provider-access-modes";
export { buildSlashCommandsKey } from "@/lib/slash-command";

/**
 * Build an inline error block (rendered by `ErrorBlock`). Increments the
 * session's block counter to keep IDs unique. Caller is responsible for
 * appending the block to `session.blocks` and any additional patch (e.g.
 * lifecycle transitions, `removePendingPromptBlocks`, etc.).
 */
export function makeErrorBlock(
  session: SessionEntry,
  content: string,
  options: { code?: string; idPrefix?: string; blockId?: string | null } = {},
): AgentBlockData {
  session.streamingState.counter += 1;
  return {
    id: options.blockId ?? `${options.idPrefix ?? "ws-err"}-${session.streamingState.counter}`,
    type: "error",
    content,
    ...(options.code ? { errorCode: options.code } : {}),
  };
}

/**
 * Build the blocks patch that appends an inline error block to a session — the
 * `makeErrorBlock` → `blocksPatchWithDerived([...blocks, block])` dance shared by
 * every "surface this failure in the transcript" path.
 */
export function appendErrorBlockPatch(
  session: SessionEntry,
  content: string,
  options: { code?: string; idPrefix?: string } = {},
): Pick<SessionEntry, "blocks" | "rootBlocks" | "toolResultMap"> {
  const errorBlock = makeErrorBlock(session, content, options);
  return blocksPatchWithDerived(session.streamingState, [...session.blocks, errorBlock]);
}

export function appendClientTranscriptErrorPatch(
  session: SessionEntry,
  code: keyof typeof CLIENT_TRANSCRIPT_ERRORS,
): Pick<SessionEntry, "blocks" | "rootBlocks" | "toolResultMap"> {
  return appendErrorBlockPatch(session, CLIENT_TRANSCRIPT_ERRORS[code].message, { code });
}

/**
 * A widget's answer waits for the agent's receipt whenever the provider
 * gives one, between turns too: one that never reached the agent unlocks its
 * widget instead of reading as sent.
 */
export function alwaysTracksReceipt(source: PromptSource | undefined): boolean {
  return source === "ui_submission";
}

export function buildQueuedPromptPatch(
  session: SessionEntry,
  text: string,
  options: PromptDispatchOptions = {},
): Pick<SessionEntry, "queuedPrompts"> {
  const queuedPrompt: QueuedPrompt = {
    text,
    messageUuid: options.messageUuid ?? crypto.randomUUID(),
  };
  if (options.attachments && options.attachments.length > 0)
    queuedPrompt.attachments = options.attachments;
  if (options.branchSetup) queuedPrompt.branchSetup = options.branchSetup;
  if (options.claudeProfile) queuedPrompt.claudeProfile = options.claudeProfile;
  if (options.source) queuedPrompt.source = options.source;
  if (options.projectId !== undefined) queuedPrompt.projectId = options.projectId;
  return {
    queuedPrompts: [...session.queuedPrompts, queuedPrompt],
  };
}

/**
 * The initialization reply owns the current mode. Keep an explicit chip
 * choice only while the replay still has to send it to the confirmed provider.
 */
export function initializedPermissionMode(
  session: SessionEntry,
  provider: string | undefined,
  reported: string | undefined,
): PermissionMode | null {
  const providerId = provider ?? session.currentSelection?.providerId;
  const pending = session.pendingInitPermissionMode;
  if (!reported) return null;
  if (
    providerId &&
    pending &&
    providerAcceptsMode(
      providerId,
      pending,
      workspaceProvider(session.worktreePath ?? session.cwd, providerId)?.modes ?? [],
    )
  )
    return pending;
  return parsePermissionMode(reported);
}

export function buildQueuedInitEnvelopes(session: SessionEntry): WsEnvelope[] {
  if (!session.serverSessionId) return [];

  const envelopes: WsEnvelope[] = [];
  // Replay an explicit choice the init reply has not acknowledged before any
  // queued `prompt.send` so the spawn picks it up. The current mode is never
  // replayed: on a reconnect it is the confirmed value from before the
  // outage, and a setting changed meanwhile waits in the outbound queue —
  // replaying the old mode after it would silently undo the user's choice.
  // A choice the provider can't run was replaced by the backend's report in
  // `handleInitialized`; it is dropped. Providers without a built-in mode
  // table get only the modes their catalog declares.
  const providerId = session.currentSelection?.providerId;
  const provider = providerId
    ? workspaceProvider(session.worktreePath ?? session.cwd, providerId)
    : undefined;
  const pendingMode = session.pendingInitPermissionMode;
  if (
    pendingMode !== null &&
    pendingMode === session.permissionMode &&
    (!providerId || canReplayPermissionMode(providerId, pendingMode, provider?.modes ?? []))
  ) {
    envelopes.push(createModeSet(session.serverSessionId, pendingMode));
  }
  // Initialization reports the persisted mode, which can predate a chip change.
  const pendingAccess = session.pendingInitAccessMode;
  if (
    pendingAccess &&
    (!providerId ||
      providerAccessModeConfig(providerId, null) ||
      provider?.access_modes?.some(({ id }) => id === pendingAccess))
  ) {
    envelopes.push(createAccessModeSet(session.serverSessionId, pendingAccess));
  }
  for (const prompt of session.queuedPrompts) {
    envelopes.push(
      createPromptSend(session.serverSessionId, prompt.text, {
        attachments: prompt.attachments,
        branchSetup: prompt.branchSetup,
        claudeProfile: prompt.claudeProfile,
        messageUuid: prompt.messageUuid,
        source: prompt.source,
        projectId: prompt.projectId,
        trackPromptReceipt: session.supportsPromptReceipts && alwaysTracksReceipt(prompt.source),
      }),
    );
  }
  return envelopes;
}
