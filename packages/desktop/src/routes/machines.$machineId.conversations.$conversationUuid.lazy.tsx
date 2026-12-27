import type { ReactElement } from "react";
import { createLazyFileRoute } from "@tanstack/react-router";
import { RemoteConversationView } from "@/components/remote-conversation/RemoteConversationView";

/**
 * A conversation that runs on another machine of the mesh, by machine and
 * conversation uuid (ids collide across machines).
 */
export const Route = createLazyFileRoute("/machines/$machineId/conversations/$conversationUuid")({
  component: RemoteConversationRoute,
});

function RemoteConversationRoute(): ReactElement {
  const { machineId, conversationUuid } = Route.useParams();
  return <RemoteConversationView nodeId={machineId} uuid={conversationUuid} />;
}
