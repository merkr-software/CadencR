import { translateUi } from "@/lib/i18n/ui";
import { normalizeMessageUuid } from "@/lib/message-uuid";
import { providerAccessModeConfig } from "@/lib/provider-access-modes";
import { getMachineClient } from "@/lib/mesh/machine-registry";
import type { PendingFirstPrompt } from "@/lib/mesh/pending-first-prompt";
import { machineDisplayName, useMachineRegistryStore } from "@/stores/machine-registry-store";
import { useWsSessionStore } from "@/stores/ws-session-store";
import type { SessionEntry } from "@/stores/ws-session-types";
import { remoteSessionNode } from "@/stores/ws-session-targets";
import { resolveFirstPromptExtras, type FirstPromptExtras } from "./first-prompt-extras";

/** How long the machine has to show the delivered prompt in its history before the next open checks again. */
const PERSISTED_WAIT_MS = 60_000;

/** A setting picked for the conversation that its machine did not confirm: the prompt is held. */
export class FirstPromptSettingsRefused extends Error {
  constructor(machineName: string) {
    super(
      translateUi(
        "mesh.start.firstPromptSettingsRefused",
        "{{machine}} did not take a setting picked for this conversation, so its first prompt was not sent",
        { machine: machineName },
      ),
    );
    this.name = "FirstPromptSettingsRefused";
  }
}

function machineNameOf(sessionId: string): string {
  const nodeId = remoteSessionNode(sessionId);
  return nodeId ? machineDisplayName(useMachineRegistryStore.getState(), nodeId) : "";
}

type SessionBlocks = SessionEntry["blocks"];

/** `blocks` hold the machine's stored copy of the message `wanted` (a normalized uuid). */
function holdsStoredMessage(blocks: SessionBlocks | undefined, wanted: string): boolean {
  if (!blocks) return false;
  // The prompt is among the newest user messages: search from the end.
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i];
    if (
      block.type === "user_message" &&
      block.messageDbId != null &&
      block.messageUuid !== undefined &&
      normalizeMessageUuid(block.messageUuid) === wanted
    )
      return true;
  }
  return false;
}

/** The machine already stored a message under this uuid: the prompt arrived. */
export function promptInHistory(sessionId: string, messageUuid: string): boolean {
  const blocks = useWsSessionStore.getState().sessions[sessionId]?.blocks;
  return holdsStoredMessage(blocks, normalizeMessageUuid(messageUuid));
}

/**
 * Resolves true once the machine's history holds the prompt (its stored
 * copy, with a database id); false when it does not within `timeoutMs`, or
 * the socket drops first (the reconnect checks the history again).
 */
export function waitForPromptInHistory(
  sessionId: string,
  messageUuid: string,
  timeoutMs = PERSISTED_WAIT_MS,
): Promise<boolean> {
  if (promptInHistory(sessionId, messageUuid)) return Promise.resolve(true);
  if (!useWsSessionStore.getState().sessions[sessionId]?.isConnected) return Promise.resolve(false);
  const wanted = normalizeMessageUuid(messageUuid);
  return new Promise((resolve) => {
    const finish = (found: boolean): void => {
      clearTimeout(timer);
      unsubscribe();
      resolve(found);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    // Every store write reaches here (any session streaming): only this session's changes are read.
    let seen = useWsSessionStore.getState().sessions[sessionId];
    const unsubscribe = useWsSessionStore.subscribe((state) => {
      const session = state.sessions[sessionId];
      if (session === seen) return;
      const blocksChanged = session?.blocks !== seen?.blocks;
      seen = session;
      if (blocksChanged && holdsStoredMessage(session?.blocks, wanted)) finish(true);
      else if (!session?.isConnected) finish(false);
    });
  });
}

/** The profile and Fast mode picked here, checked against the conversation's machine. */
async function firstPromptExtras(
  sessionId: string,
  projectPath: string,
  prompt: PendingFirstPrompt,
): Promise<FirstPromptExtras> {
  const nodeId = remoteSessionNode(sessionId);
  if (!nodeId || !getMachineClient(nodeId)) return { claudeProfile: undefined, fastMode: null };
  const current = useWsSessionStore.getState().sessions[sessionId]?.currentSelection;
  return resolveFirstPromptExtras(prompt, {
    machine: nodeId,
    machineName: machineNameOf(sessionId),
    projectPath,
    currentProviderId: current?.providerId,
    currentModelId: current?.modelId,
  });
}

/**
 * What the composer picked and the machine's new session does not have yet,
 * sent before the prompt, in order. A provider or model switch resets the
 * modes and effort there, so after one they are all sent again. False when a
 * setting could not even leave (not connected; already said).
 */
function applyComposerPicks(sessionId: string, prompt: PendingFirstPrompt): boolean {
  const store = useWsSessionStore.getState();
  const session = store.sessions[sessionId];
  const { selection, settings } = prompt;
  const current = session?.currentSelection;
  let switched = false;
  let sent = true;
  if (selection && current?.providerId === selection.providerId) {
    // Same provider: a model change.
    if (current.modelId !== selection.modelId) {
      sent &&= store.setModel(sessionId, selection.modelId, selection.providerId);
      switched = true;
    }
  } else if (selection) {
    // Another provider: the atomic provider switch.
    sent &&= store.setProvider(sessionId, selection.providerId, selection.modelId);
    switched = true;
  }
  if (switched || session?.permissionMode !== settings.permissionMode)
    sent &&= store.setPermissionMode(sessionId, settings.permissionMode);
  // Only a provider with an access axis takes one (the composer shows its chip then).
  const hasAccessAxis = providerAccessModeConfig(selection?.providerId ?? current?.providerId);
  if (hasAccessAxis && (switched || session?.accessMode !== settings.accessMode))
    sent &&= store.setAccessMode(sessionId, settings.accessMode);
  const effort = settings.thinkingEffort;
  if (effort !== undefined && (switched || session?.currentThinkingEffort !== effort))
    sent &&= store.setThinkingEffort(sessionId, effort);
  return sent;
}

/** Every setting sent so far was confirmed by the machine, or the prompt is held. */
async function requireConfirmedSettings(sessionId: string): Promise<void> {
  const outcomes = await useWsSessionStore.getState().awaitPendingCommands(sessionId);
  // Every setting answers with success; silence is not a confirmation.
  if (outcomes.some((outcome) => outcome !== "confirmed" && outcome !== "superseded"))
    throw new FirstPromptSettingsRefused(machineNameOf(sessionId));
}

async function turnFastModeOn(
  sessionId: string,
  fastMode: NonNullable<FirstPromptExtras["fastMode"]>,
): Promise<void> {
  const store = useWsSessionStore.getState();
  if (fastMode.supportsConfigInheritance)
    store.queueRuntimeOverride(sessionId, { fast_mode: true });
  else await store.setFastMode(sessionId, true);
}

/**
 * The first prompt of a conversation this device started on another machine,
 * all bound to that one session (`sessionId`), never to whatever the view
 * shows by the time an await returns: the picks, confirmed by the machine,
 * then Fast mode, then the prompt under its own uuid. Resolves true once the
 * machine's history holds it, false when that is still unknown (the saved copy
 * stays; the next open checks the history before sending it again).
 */
export async function sendFirstPrompt(
  sessionId: string,
  projectPath: string,
  prompt: PendingFirstPrompt,
): Promise<boolean> {
  // Already there: an earlier attempt arrived before its answer was lost.
  if (promptInHistory(sessionId, prompt.messageUuid)) return true;
  const extras = await firstPromptExtras(sessionId, projectPath, prompt);
  // A setting could not even leave (not connected, already said): kept for the next connection.
  if (!applyComposerPicks(sessionId, prompt)) return false;
  await requireConfirmedSettings(sessionId);
  if (extras.fastMode) {
    await turnFastModeOn(sessionId, extras.fastMode);
    await requireConfirmedSettings(sessionId);
  }
  await useWsSessionStore.getState().deliverPrompt(sessionId, prompt.text, {
    ...prompt.options,
    messageUuid: prompt.messageUuid,
    claudeProfile: extras.claudeProfile,
  });
  return waitForPromptInHistory(sessionId, prompt.messageUuid);
}
