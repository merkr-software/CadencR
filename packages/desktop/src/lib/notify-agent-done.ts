import { translateUi } from "@/lib/i18n/ui";
import type { QueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import {
  getGetWorkspaceSettingQueryKey,
  getListProjectsQueryKey,
  getMessagePreview,
  getPendingGate,
  type Project,
  type SettingValueResponse,
} from "@/api/generated";
import {
  desktopBridge,
  type NotifyBridgeOptions,
  type NotificationClickPayload,
  type NotificationFallbackPayload,
} from "@/lib/desktop-bridge";
import { apiErrorMessage } from "@/lib/api-errors";
import { NOTIFICATION_MODE_KEY, parseNotificationMode } from "@/lib/notification-mode";
import { readNotificationBody } from "@/lib/notification-body";
import { plainPreview } from "@/lib/notch/notch-action";
import { notchSupportedHere } from "@/lib/notch/notch-capabilities";
import { announceConversationOpened } from "@/lib/conversation-opened";
import { queryClient } from "@/lib/queryClient";
import { wsSessionIdFromFeature } from "@/lib/ws-session-id";
import { isPaneInUse } from "@/stores/agents-view-store";

let permissionCache: boolean | null = null;

/**
 * Initialize notification permission check.
 * Must be called once at app startup before any notifications are sent.
 *
 * On macOS there is no programmatic API to query the user's notification
 * authorization state, so this only verifies the OS *supports* notifications
 * at all — it does not guarantee delivery. Authorization failures (denied
 * permission, Focus mode, missing entitlement) are surfaced asynchronously
 * via `listenForNotificationFailures`.
 */
export async function initNotificationPermission(): Promise<void> {
  try {
    permissionCache = await desktopBridge.notifyPermission();
  } catch {
    permissionCache = false;
  }
}

/**
 * Read the user's notification-mode preference from React Query's
 * workspace-settings cache. Every settings write puts the confirmed value in
 * this cache, so non-React callers stay in sync without a separate
 * module-level cache.
 */
export function readNotificationMode() {
  const cached = queryClient.getQueryData<SettingValueResponse>(
    getGetWorkspaceSettingQueryKey(NOTIFICATION_MODE_KEY),
  );
  return parseNotificationMode(cached?.value);
}

/**
 * Surface main-process notification failures (denied permission, Focus mode,
 * missing entitlement, …) as a toast so users aren't left wondering why
 * nothing fired. Returns a cleanup function for use in useEffect.
 */
export function listenForNotificationFailures(): () => void {
  return desktopBridge.onNotificationFailed((payload) => {
    toast.error(translateUi("notifications.systemBlocked", "System notification was blocked"), {
      description: payload.reason,
    });
  });
}

/** What a notification says happened. */
export type NotifyStatus = "completed" | "error" | "needs_input";

/**
 * What a conversation's status change tells the user, on any machine: a gate
 * opening, or a turn ending (failed or not). Null when it tells nothing.
 */
export function transitionNotifyStatus(
  prevStatus: string | undefined,
  nextStatus: string,
  failed: boolean,
): NotifyStatus | null {
  if (nextStatus === "question" && prevStatus !== "question") return "needs_input";
  const endedTurn = nextStatus === "idle" && (failed || prevStatus === "agent");
  if (!endedTurn) return null;
  return failed ? "error" : "completed";
}

/** The route path the app shows: hash history keeps it in `location.hash`. */
export function currentHashPath(): string {
  return window.location.hash.replace(/^#/, "").split("?")[0] ?? "";
}

interface NotifyOptions {
  status: NotifyStatus;
  featureTitle: string;
  featureId: number;
  projectId: number;
  routeType: "session";
  /** What happened, when it is neither what a gate asks nor the latest reply. */
  body?: string;
}

/**
 * True when this window is currently showing the given feature's conversation.
 * Used to suppress notifications — and the sidebar unread dot — for the
 * feature the user is already looking at.
 *
 * Reads the hash route, not `window.location.pathname`: the app uses hash
 * history, so the route path lives in `window.location.hash` (`#/ws-session/…`)
 * and `pathname` is always `/` (which silently defeated this guard). Parsed
 * inline rather than via the router to avoid a router→routes→stores import
 * cycle through this module.
 */
export function isViewingFeature(featureId: number): boolean {
  return currentHashPath() === `/ws-session/${wsSessionIdFromFeature(featureId)}`;
}

/** Whether the OS takes notifications from this app (checked once at startup). */
export function systemNotificationsPermitted(): boolean {
  return permissionCache === true;
}

/** Colored status emoji prefixed to the title (`<emoji> | <feature title>`). */
export function statusEmoji(status: NotifyOptions["status"]): string {
  switch (status) {
    case "completed":
      return "🟢";
    case "error":
      return "🔴";
    case "needs_input":
      return "🟠";
  }
}

/**
 * A notification's second line, read on this machine: the open gate's ask,
 * or the latest reply. `plainReply` strips the reply's markdown; a gate's
 * command or path stays as the agent asked it.
 */
function fetchNotificationBody(opts: NotifyOptions, plainReply = false): Promise<string | null> {
  if (opts.body) return Promise.resolve(opts.body);
  return readNotificationBody(opts.status, {
    gate: () => getPendingGate(opts.featureId),
    preview: async () => {
      const reply = await getMessagePreview(opts.featureId);
      return plainReply && reply.preview ? { preview: plainPreview(reply.preview) } : reply;
    },
  });
}

/** Hand a notification to the OS (or the in-app fallback); a failure is toasted. */
export async function sendDesktopNotification(opts: NotifyBridgeOptions): Promise<void> {
  try {
    await desktopBridge.notify(opts);
  } catch (e: unknown) {
    toast.error(translateUi("notifications.sendError", "Couldn't send notification"), {
      description: apiErrorMessage(e, String(e)),
    });
  }
}

/**
 * The user is looking at this conversation right now: Cadencr is the focused
 * app and shows it, on its page or as the pane in use on the Agents page. With
 * Cadencr in the background the same route is not "seen", so the notification
 * still fires.
 */
export function isWatchingFeature(featureId: number): boolean {
  return document.hasFocus() && (isViewingFeature(featureId) || isPaneInUse(featureId));
}

/**
 * Send a native desktop notification for agent events (completion, error,
 * or waiting for user input), unless the user is already watching that feature.
 * Title is `<emoji> | <feature title>`; the body is what an open gate asks,
 * or the start of the agent's latest reply (falling back to the feature title). Clicking navigates to the
 * route and focuses the prompt.
 *
 * Fire-and-forget: the preview fetch is gated behind the same guards so we
 * never hit the network for a notification that won't show.
 */
export function notifyAgentDone(opts: NotifyOptions): void {
  const chosen = readNotificationMode();
  if (chosen === "off") return;
  if (isWatchingFeature(opts.featureId)) return;
  if (chosen === "notch" && notchSupportedHere()) {
    void notifyThroughNotch(opts);
    return;
  }
  // The destination is shared across devices; one that can't host the notch
  // falls back to the system banner.
  const mode = chosen === "notch" ? "native" : chosen;
  if (!permissionCache) return;

  void (async () => {
    const preview = await fetchNotificationBody(opts);
    await sendDesktopNotification({
      title: `${statusEmoji(opts.status)} | ${opts.featureTitle}`,
      body: preview ?? opts.featureTitle,
      featureId: opts.featureId,
      projectId: opts.projectId,
      routeType: opts.routeType,
      mode,
    });
  })();
}

/**
 * Peek the notification out of the macOS notch island instead of a banner.
 * The island fills in the provider and project from its own snapshot.
 */
async function notifyThroughNotch(opts: NotifyOptions): Promise<void> {
  const body = await fetchNotificationBody(opts, true);
  try {
    await desktopBridge.notchNotify({
      id: crypto.randomUUID(),
      featureId: opts.featureId,
      projectId: opts.projectId,
      status: opts.status,
      title: opts.featureTitle.trim().slice(0, 200) || null,
      body: (body ?? "").slice(0, 600),
    });
  } catch (e: unknown) {
    toast.error(translateUi("notifications.notchError", "Couldn't show the notch notification"), {
      description: apiErrorMessage(e, String(e)),
    });
  }
}

/**
 * Convenience wrapper: notify that an agent is waiting for user input.
 */
export function notifyAgentNeedsInput(opts: Omit<NotifyOptions, "status">): void {
  notifyAgentDone({ ...opts, status: "needs_input" });
}

type NavigateFn = (opts: {
  to: string;
  params?: Record<string, string>;
  search?: Record<string, unknown>;
}) => Promise<void>;

/**
 * Listen for notification clicks and navigate to the relevant route.
 * Returns a cleanup function for use in useEffect.
 */
export function listenForNotificationClicks(
  navigate: NavigateFn,
  queryClient: QueryClient,
): () => void {
  return desktopBridge.onNotificationClicked((payload: NotificationClickPayload) => {
    openFromNotification(payload, navigate, queryClient);
  });
}

/**
 * In dev mode the main process can't deliver native notifications under
 * the Cadencr bundle id (the running binary is `com.github.Electron`),
 * so it forwards the payload here and we render an in-app toast
 * with an "Open" action that uses the same routing as a real click.
 * Returns a cleanup function for use in useEffect.
 */
export function listenForNotificationFallbacks(
  navigate: NavigateFn,
  queryClient: QueryClient,
): () => void {
  return desktopBridge.onNotificationFallback((payload: NotificationFallbackPayload) => {
    const click = payload.click;
    toast(payload.title, {
      // The title already names the conversation; the scope adds its project.
      scope: click?.route_type === "session" ? { projectId: click.project_id } : undefined,
      description: payload.body,
      action: click
        ? {
            label: translateUi("common.open", "Open"),
            onClick: () => openFromNotification(click, navigate, queryClient),
          }
        : undefined,
    });
  });
}

/**
 * Open a session route from a Web Push notification click (PWA/remote). Reuses
 * the exact navigation the desktop notification path uses, so both shells land
 * on the same screen and focus the prompt.
 */
export function openSessionFromPush(
  navigate: NavigateFn,
  queryClient: QueryClient,
  featureId: number,
  projectId: number,
): void {
  openFromNotification(
    { feature_id: featureId, project_id: projectId, route_type: "session" },
    navigate,
    queryClient,
  );
}

function openFromNotification(
  payload: NotificationClickPayload,
  navigate: NavigateFn,
  queryClient: QueryClient,
): void {
  if (payload.route_type === "machine") {
    // A conversation running on another machine: its own route, served by that machine.
    focusPromptAfter(
      navigate({
        to: "/machines/$machineId/conversations/$conversationUuid",
        params: { machineId: payload.machine_id, conversationUuid: payload.conversation_uuid },
      }),
    );
    announceConversationOpened(payload.conversation_uuid);
    return;
  }
  const { feature_id, project_id } = payload;
  const nav = navigate({
    to: "/ws-session/$sessionId",
    params: { sessionId: `ws-feature-${feature_id}` },
    search: {
      cwd: lookupProjectPath(queryClient, project_id),
      featureId: feature_id,
      projectId: project_id,
    },
  });
  focusPromptAfter(nav);
  announceConversationOpened(feature_id);
}

function focusPromptAfter(navigation: Promise<void>): void {
  void navigation.then(() => {
    setTimeout(() => window.dispatchEvent(new CustomEvent("cadencr:focus-prompt")), 100);
  });
}

function lookupProjectPath(queryClient: QueryClient, projectId: number): string {
  for (const [, data] of queryClient.getQueriesData<Project[]>({
    queryKey: getListProjectsQueryKey(),
  })) {
    const project = data?.find((p) => p.id === projectId);
    if (project) return project.path;
  }
  return "";
}
