import { useCallback } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import type { RemoteConversation } from "@/lib/mesh/sidebar-merge";

const REMOTE_PATH = /^\/machines\/([^/]+)\/conversations\/([^/]+)$/;

/** The machine and conversation a remote conversation route names, or null for any other path. */
export function parseRemoteConversationPath(
  pathname: string,
): { nodeId: string; uuid: string } | null {
  const match = REMOTE_PATH.exec(pathname);
  return match
    ? { nodeId: decodeURIComponent(match[1]), uuid: decodeURIComponent(match[2]) }
    : null;
}

/** Whether this conversation of another machine is the one open; re-renders only when that flips. */
export function useIsRemoteConversationOpen(uuid: string): boolean {
  return useRouterState({
    select: (state) => parseRemoteConversationPath(state.location.pathname)?.uuid === uuid,
  });
}

/** Whether the page on screen is another machine's conversation. */
export function useIsRemoteConversationRoute(): boolean {
  return useRouterState({
    select: (state) => parseRemoteConversationPath(state.location.pathname) !== null,
  });
}

/** Open another machine's conversation: its machine's client and socket serve the view. */
export function useOpenRemoteConversation(): (
  conversation: Pick<RemoteConversation, "nodeId" | "uuid">,
) => void {
  const navigate = useNavigate();
  return useCallback(
    (conversation: Pick<RemoteConversation, "nodeId" | "uuid">) =>
      void navigate({
        to: "/machines/$machineId/conversations/$conversationUuid",
        params: { machineId: conversation.nodeId, conversationUuid: conversation.uuid },
      }),
    [navigate],
  );
}
