import type { Feature, MessagePreviewResponse } from "@/api/generated";
import { readNotificationBody } from "@/lib/notification-body";
import { translateUi } from "@/lib/i18n/ui";
import {
  currentHashPath,
  readNotificationMode,
  sendDesktopNotification,
  statusEmoji,
  systemNotificationsPermitted,
  transitionNotifyStatus,
  type NotifyStatus,
} from "@/lib/notify-agent-done";
import { parseRemoteConversationPath } from "@/lib/mesh/remote-conversation-route";
import { apiErrorMessage } from "@/lib/api-errors";
import { getMachineFeature, getMachinePendingGate } from "@/lib/mesh/machine-api";
import type { MachineClient } from "@/lib/mesh/machine-client";
import { getMachineClient } from "@/lib/mesh/machine-registry";
import { machineDisplayName, useMachineRegistryStore } from "@/stores/machine-registry-store";
import type { RemoteStatusTransition } from "@/stores/remote-status-store";

/** A conversation of a machine that has not listed it yet is waited for this long. */
const LISTING_WAIT_MS = 10_000;
/** Events already notified; old keys cannot come back (request ids and turn starts rotate). */
const MAX_REMEMBERED = 200;
const notified = new Set<string>();

/**
 * Notify this device of another machine's gates and finished turns, as this
 * machine's own are (`notifyTransition`): the same setting, the same "already
 * watching it" rule, a click that opens the conversation (on its machine's
 * route). The same event arriving twice (a snapshot after a reconnect, a
 * replayed update) notifies once.
 */
export function notifyRemoteTransitions(
  nodeId: string,
  transitions: readonly RemoteStatusTransition[],
): void {
  for (const transition of transitions) {
    const status = notifyStatus(transition);
    if (status === null) continue;
    const key = eventKey(nodeId, transition, status);
    if (notified.has(key)) continue;
    remember(key);
    void notifyWhenListed(nodeId, transition, status);
  }
}

/**
 * What the transition tells the user, or null when it tells nothing. A gate
 * that replaces another one while the session keeps waiting is a new gate:
 * the status alone does not change.
 */
export function notifyStatus(transition: RemoteStatusTransition): NotifyStatus | null {
  if (replacedGate(transition)) return "needs_input";
  return transitionNotifyStatus(transition.prevStatus, transition.nextStatus, transition.failed);
}

function replacedGate(transition: RemoteStatusTransition): boolean {
  return (
    transition.prevStatus === "question" &&
    transition.nextStatus === "question" &&
    transition.requestId !== null &&
    transition.requestId !== transition.prevRequestId
  );
}

/** One event, however many times it arrives: a gate by its request, a turn by its start. */
export function eventKey(
  nodeId: string,
  transition: RemoteStatusTransition,
  status: NotifyStatus,
): string {
  const gate = status === "needs_input";
  const instance = gate
    ? (transition.requestId ?? `turn:${transition.turnStartedAtMs ?? "?"}`)
    : `turn:${transition.turnStartedAtMs ?? "?"}`;
  return `${nodeId}:${transition.sessionId}:${gate ? "gate" : "end"}:${instance}`;
}

function remember(key: string): void {
  notified.add(key);
  if (notified.size <= MAX_REMEMBERED) return;
  const oldest = notified.values().next().value;
  if (oldest !== undefined) notified.delete(oldest);
}

/** Test-only: forget what was notified. */
export function resetRemoteNotificationsForTest(): void {
  notified.clear();
}

function listedFeature(nodeId: string, featureId: number): Feature | undefined {
  return useMachineRegistryStore
    .getState()
    .snapshots[nodeId]?.features.find((feature) => feature.id === featureId);
}

/**
 * The conversation's title and uuid come from its machine's list: a
 * conversation started there a moment ago may not be listed yet, so wait
 * for the list that names it (a feature event refetches it).
 */
function notifyWhenListed(
  nodeId: string,
  transition: RemoteStatusTransition,
  status: NotifyStatus,
): Promise<void> {
  const { featureId, requestId } = transition;
  const listed = listedFeature(nodeId, featureId);
  if (listed) return notifyRemote(nodeId, listed, status, requestId);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      unsubscribe();
      resolve();
    }, LISTING_WAIT_MS);
    const unsubscribe = useMachineRegistryStore.subscribe(() => {
      const feature = listedFeature(nodeId, featureId);
      if (!feature) return;
      clearTimeout(timer);
      unsubscribe();
      void notifyRemote(nodeId, feature, status, requestId).then(resolve);
    });
  });
}

/** The user is looking at this conversation: Cadencr is focused and shows its route. */
export function isWatchingRemoteConversation(nodeId: string, uuid: string): boolean {
  if (!document.hasFocus()) return false;
  const open = parseRemoteConversationPath(currentHashPath());
  return open?.nodeId === nodeId && open.uuid === uuid;
}

async function notifyRemote(
  nodeId: string,
  feature: Feature,
  status: NotifyStatus,
  requestId: string | null,
): Promise<void> {
  const chosen = readNotificationMode();
  if (chosen === "off") return;
  if (isWatchingRemoteConversation(nodeId, feature.uuid)) return;
  if (!systemNotificationsPermitted()) return;
  // The notch island resolves conversations of this machine only: another
  // machine's falls back to the system banner, as on a device without a notch.
  const mode = chosen === "in_app" ? "in_app" : "native";
  const machine = machineDisplayName(useMachineRegistryStore.getState(), nodeId);
  // What its gate asks, or its latest reply: read on its machine (best-effort, like this machine's).
  const client = getMachineClient(nodeId);
  const [conversation, preview] = await Promise.all([
    currentTitle(client, feature),
    client
      ? readNotificationBody(status, {
          gate: () => getMachinePendingGate(client, feature.id),
          // A gate replaced since (or a later one of the same snapshot) is not this one.
          requestId,
          preview: () =>
            client.get<MessagePreviewResponse>(`/api/features/${feature.id}/message-preview`),
        })
      : null,
  ]);
  const title = translateUi("mesh.notifications.title", "{{conversation}} · {{machine}}", {
    conversation,
    machine,
  });
  await sendDesktopNotification({
    title: `${statusEmoji(status)} | ${title}`.slice(0, 120),
    body: (preview ?? conversation).slice(0, 500) || machine,
    routeType: "machine",
    machineId: nodeId,
    conversationUuid: feature.uuid,
    mode,
  });
}

/**
 * The conversation's title now: the machine's list read earlier can predate
 * a rename (its refetch after the rename event is debounced). Best-effort,
 * like the preview: on failure the listed title still names it.
 */
async function currentTitle(client: MachineClient | null, listed: Feature): Promise<string> {
  if (!client) return listed.title;
  try {
    const { title } = await getMachineFeature(client, listed.id);
    return title.trim() !== "" ? title : listed.title;
  } catch (e) {
    // The message only: another machine's request error carries its token.
    console.warn("[notify] conversation title read failed:", apiErrorMessage(e, String(e)));
    return listed.title;
  }
}
