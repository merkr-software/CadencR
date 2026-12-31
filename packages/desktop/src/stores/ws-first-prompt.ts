/**
 * The first prompt of a conversation not started yet: it names the project
 * its composer showed, and comes back to that composer when the service
 * refuses it. Nothing was lost, and no agent started in another folder.
 */
import { toast } from "@/lib/toast";
import { sessionToastScope } from "@/lib/ws-session-id";
import { isSettingsRepairError } from "@/lib/api-errors";
import { queryClient } from "@/lib/queryClient";
import { translateUi } from "@/lib/i18n/ui";
import { FeatureStatus } from "@/api/generated";
import { holdsOnlyErrors } from "@/hooks/ws-session-snapshot";
import { loadFeature, refreshAfterProjectChange } from "@/lib/provisional/queries";
import type { PromptAttachmentPayload } from "@/types/agent-types";
import { createSessionConfigState, createStreamHealth, updateSession } from "./ws-session-types";
import type { SessionEntry } from "./ws-session-types";
import type { StoreAccessors } from "./ws-envelope-types";
import { createSessionLaunchState } from "./ws-launch-state";
import { blocksPatchWithDerived } from "./ws-message-processing";
import { isRemoteSessionId } from "./ws-session-targets";
import type { SessionTransport } from "./ws-session-transport";

/** Another device changed the project just before the prompt arrived. */
const PROJECT_CHANGED = "FEATURE_PROJECT_CHANGED";
/** The service closed its session, and the project is still the same. */
const SESSION_CLOSED = "SESSION_NOT_FOUND";

/** What a composer gets back. */
type PromptContent = { text: string; attachments: readonly PromptAttachmentPayload[] };

/** What a refused first prompt gives back to the composer. */
export interface HeldPrompt extends PromptContent {
  /** It left: only the service's answer can still give it back. Before, a failed delivery does. */
  sent: boolean;
  /** Its conversation was opened again in another project since. */
  reopened: boolean;
}

/** Hold a first prompt until the transcript shows one: another can leave before it is answered. */
export function holdFirstPrompt(
  transport: SessionTransport,
  text: string,
  attachments: readonly PromptAttachmentPayload[] = [],
): void {
  const held = { text, attachments, sent: false, reopened: false };
  transport.firstPrompts = [...transport.firstPrompts, held];
}

/** Follow the first prompt held last: one that never leaves goes back through its own delivery. */
export function followFirstPrompt(
  transport: SessionTransport,
  delivery: Promise<void>,
): Promise<void> {
  const held = transport.firstPrompts.at(-1);
  return delivery.then(
    () => {
      if (held) held.sent = true;
    },
    (error: unknown) => {
      transport.firstPrompts = transport.firstPrompts.filter((other) => other !== held);
      throw error;
    },
  );
}

/**
 * Its session is gone, or belonged to the previous project's folder: what that
 * session reported is dropped, its errors with it, and the next `session.init`
 * opens another. The conversation's own state (its record, its model, its
 * draft) stays, and so do the messages of one that started elsewhere meanwhile.
 */
export function reopenedSessionPatch(session: SessionEntry): Partial<SessionEntry> {
  return {
    ...(holdsOnlyErrors(session) ? blocksPatchWithDerived(session.streamingState, []) : {}),
    serverSessionId: "",
    initRequestId: null,
    runtimeSessionId: "",
    runtimeConfigReady: false,
    mcpServers: null,
    mcpServersError: null,
    contextUsage: null,
    slashCommands: [],
    slashCommandsKey: null,
    slashCommandsLoading: false,
    slashCommandsRequestRef: null,
    slashCommandsError: null,
    streamHealth: createStreamHealth(),
    cwd: null,
    ...createSessionConfigState(),
    ...createSessionLaunchState(),
  };
}

function giveBack(
  ctx: StoreAccessors,
  sessionId: string,
  transport: SessionTransport,
  prompts: readonly HeldPrompt[],
): void {
  transport.firstPrompts = transport.firstPrompts.filter((held) => !prompts.includes(held));
  const content: PromptContent = {
    text: prompts.map((held) => held.text).join("\n\n"),
    attachments: prompts.flatMap((held) => held.attachments),
  };
  ctx.set({ composerPrefill: { sessionId, ...content, restores: true } });
}

/**
 * Hand the first prompt back when it was refused before it was saved. `true`
 * when the refusal is fully reported here, in a toast: an error in the
 * transcript would start a conversation nothing was sent to, and take its
 * project, its branch and its worktree out of reach. One saved
 * there, or that offers a repair, is still shown where errors are.
 */
export function returnRefusedFirstPrompt(
  ctx: StoreAccessors,
  sessionId: string,
  refusal: { code?: string; message?: string; blockId?: string | null } | null,
): boolean {
  const transport = ctx.transport.get(sessionId);
  const refused = transport?.firstPrompts.filter((held) => held.sent) ?? [];
  const session = ctx.getSession(sessionId);
  // Saved: the transcript shows it.
  if (!transport || refused.length === 0 || !holdsOnlyErrors(session)) return false;
  giveBack(ctx, sessionId, transport, refused);
  const reopened = refused.some((held) => held.reopened);
  if (refusal?.code !== PROJECT_CHANGED) {
    if (!refusal?.message || refusal.blockId) return false;
    if (isSettingsRepairError(refusal.code ?? null)) return false;
    const isClosed = refusal.code === SESSION_CLOSED && !reopened;
    const patch = isClosed ? reopenedSessionPatch(session) : createSessionLaunchState();
    ctx.set(updateSession(ctx.get(), sessionId, patch));
    toast.error(refusal.message, { scope: sessionToastScope(sessionId) });
    return true;
  }
  // This screen may have followed the change already: its new session stays.
  if (!reopened) ctx.set(updateSession(ctx.get(), sessionId, reopenedSessionPatch(session)));
  if (session.featureId !== null) void refreshAfterProjectChange(queryClient, session.featureId);
  toast.warning(
    translateUi(
      "conversation.newConversation.projectChangedElsewhere",
      "This conversation's project was changed on another device. Check the project, then send again.",
    ),
    { scope: sessionToastScope(sessionId) },
  );
  return true;
}

/**
 * The connection is back after it dropped with a first prompt on its way. One
 * the service took attached the conversation to its project; otherwise it was
 * lost with the connection, and it goes back to its composer. `null` when none
 * was on its way.
 */
export function recoverFirstPrompt(ctx: StoreAccessors, sessionId: string): Promise<void> | null {
  const transport = ctx.transport.get(sessionId);
  const featureId = ctx.get().sessions[sessionId]?.featureId ?? null;
  // One that waited for the connection did not leave yet.
  const left = transport?.firstPrompts.filter((held) => held.sent) ?? [];
  if (!transport || left.length === 0 || featureId === null || isRemoteSessionId(sessionId)) {
    return null;
  }
  return giveBackLost(ctx, { sessionId, featureId, transport, left });
}

interface LeftPrompts {
  sessionId: string;
  featureId: number;
  transport: SessionTransport;
  left: readonly HeldPrompt[];
}

async function giveBackLost(
  ctx: StoreAccessors,
  { sessionId, featureId, transport, left }: LeftPrompts,
): Promise<void> {
  // The service cannot say yet: the next reconnection asks again.
  const feature = await loadFeature(queryClient, featureId).catch(() => null);
  const lost = left.filter((held) => transport.firstPrompts.includes(held));
  if (feature?.status !== FeatureStatus.provisional || lost.length === 0) return;
  giveBack(ctx, sessionId, transport, lost);
  if (transport.firstPrompts.length === 0) {
    ctx.set(updateSession(ctx.get(), sessionId, createSessionLaunchState()));
  }
  toast.warning(
    translateUi("conversation.webSocketSessionAgentTab.messageNotSent", "Message not sent"),
    { scope: sessionToastScope(sessionId) },
  );
}
