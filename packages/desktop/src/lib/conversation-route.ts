import type { useNavigate } from "@tanstack/react-router";
import { cachedFeature, cachedProject } from "@/lib/cached-features";
import { announceConversationOpened } from "@/lib/conversation-opened";
import { wsSessionIdFromFeature } from "@/lib/ws-session-id";
import type { TabKind } from "@/stores/feature-layout-schema";

type NavigateFn = ReturnType<typeof useNavigate>;

export interface ConversationRouteOptions {
  /** A tab to bring forward in the conversation opened. */
  focusTab?: TabKind;
  /** The project's path, when the caller has it; otherwise read from the projects cache. */
  cwd?: string;
  /** The caller holds the feature itself (a sidebar row, a create mutation's result). */
  featureKnown?: boolean;
}

/** Where opening a conversation navigates: its workspace, or the legacy page that resolves it. */
export type ConversationRoute =
  | {
      to: "/ws-session/$sessionId";
      params: { sessionId: string };
      search: { cwd: string; featureId: number; projectId: number; focusTab?: TabKind };
    }
  | {
      to: "/projects/$projectId/features/$featureId";
      params: { projectId: string; featureId: string };
      search?: { focusTab: TabKind };
    };

/**
 * The route that opens a conversation. Straight to its workspace when what that
 * route needs is in memory: the project's path, and a feature known to exist
 * (in a cached list or feature query, or vouched for by the caller). Otherwise
 * the legacy feature page, which fetches the feature, resolves the path and
 * says "not found" for a deleted one.
 *
 * Going through that page unmounts the conversation page, and with it every
 * workspace the pool keeps mounted (`WorkspacePool`): from a conversation, the
 * direct route is what keeps the next open instant.
 */
export function conversationRoute(
  projectId: number,
  featureId: number,
  options: ConversationRouteOptions = {},
): ConversationRoute {
  const { focusTab } = options;
  const cwd = options.cwd ?? cachedProject(projectId)?.path;
  if (cwd !== undefined && (options.featureKnown === true || cachedFeature(featureId))) {
    return {
      to: "/ws-session/$sessionId",
      params: { sessionId: wsSessionIdFromFeature(featureId) },
      search: focusTab ? { cwd, featureId, projectId, focusTab } : { cwd, featureId, projectId },
    };
  }
  const params = { projectId: String(projectId), featureId: String(featureId) };
  return focusTab
    ? { to: "/projects/$projectId/features/$featureId", params, search: { focusTab } }
    : { to: "/projects/$projectId/features/$featureId", params };
}

export interface NavigateToConversationOptions extends ConversationRouteOptions {
  /** In place of the current history entry (a page that only redirects). */
  replace?: boolean;
}

/** Navigate to `conversationRoute(projectId, featureId, options)`. */
export function navigateToConversation(
  navigate: NavigateFn,
  projectId: number,
  featureId: number,
  { replace, ...options }: NavigateToConversationOptions = {},
): void {
  const route = conversationRoute(projectId, featureId, options);
  const history = replace ? { replace } : {};
  // Each branch narrows the route union for the router's types.
  if (route.to === "/ws-session/$sessionId") void navigate({ ...route, ...history });
  else void navigate({ ...route, ...history });
  announceConversationOpened(featureId);
}
