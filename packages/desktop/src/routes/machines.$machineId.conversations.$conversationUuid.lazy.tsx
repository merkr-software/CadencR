import type { ReactElement } from "react";
import { createLazyFileRoute } from "@tanstack/react-router";
import { RemoteConversationView } from "@/components/remote-conversation/RemoteConversationView";

export const Route = createLazyFileRoute("/machines/$machineId/conversations/$conversationUuid")({
  component: RemoteConversationRoute,
});

function RemoteConversationRoute(): ReactElement {
  const { machineId, conversationUuid } = Route.useParams();
  return <RemoteConversationView nodeId={machineId} uuid={conversationUuid} />;
}
