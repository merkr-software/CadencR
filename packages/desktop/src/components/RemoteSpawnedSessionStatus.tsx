import type { ReactElement } from "react";
import { MonitorIcon } from "lucide-react";
import type { RemoteFollow } from "@/api/generated";
import { agentCardStateTextClass, AgentCardStatusGlyph } from "@/components/UnifiedAgentCardStatus";
import type { UiTranslator } from "@/lib/i18n/ui";
import {
  remoteFollowState,
  type RemoteFollowLookup,
  type RemoteFollowState,
} from "@/lib/mesh/remote-follow";
import type { AttentionState } from "@/lib/sidebar-attention";
import { cn } from "@/lib/utils";

/** What the remote spawn card shows of the session's live state. */
export type RemoteCardStatus =
  | { kind: "unfollowed" }
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "followed"; follow: RemoteFollow };

export function remoteCardStatus(followed: boolean, lookup: RemoteFollowLookup): RemoteCardStatus {
  if (!followed) return { kind: "unfollowed" };
  if (lookup.follow) return { kind: "followed", follow: lookup.follow };
  return lookup.isLoading ? { kind: "loading" } : { kind: "unavailable" };
}

export function remoteStatusLabel(status: RemoteCardStatus, t: UiTranslator): string | null {
  if (status.kind === "unfollowed") return null;
  if (status.kind === "loading")
    return t("conversation.spawnedSessionBlock.remote.loading", "Loading status…");
  if (status.kind === "unavailable")
    return t("conversation.spawnedSessionBlock.remote.unavailable", "Status unavailable");
  switch (remoteFollowState(status.follow)) {
    case "running":
      return t("conversation.spawnedSessionBlock.remote.running", "Running");
    case "waiting":
      return t("conversation.spawnedSessionBlock.remote.waiting", "Waiting for an answer");
    case "done":
      return t("conversation.spawnedSessionBlock.remote.done", "Done");
    case "failed":
      return t("conversation.spawnedSessionBlock.remote.failed", "Failed");
    case "gone":
      return t("conversation.spawnedSessionBlock.remote.gone", "Archived or deleted there");
  }
}

/** The card's look of a remote state: the local cards' status shapes and colours. */
function attention(state: RemoteFollowState): AttentionState {
  switch (state) {
    case "running":
      return "working";
    case "waiting":
      return "waiting";
    case "done":
      return "unread";
    case "failed":
      return "failed";
    case "gone":
      return "idle";
  }
}

/** The card's leading mark: the live state once followed, else the machine. */
export function RemoteStatusGlyph({ status }: { status: RemoteCardStatus }): ReactElement {
  if (status.kind !== "followed") {
    return (
      <MonitorIcon
        aria-hidden="true"
        className={cn(
          "size-3.5 shrink-0 text-muted-foreground",
          status.kind === "loading" && "animate-pulse",
        )}
      />
    );
  }
  return <AgentCardStatusGlyph state={attention(remoteFollowState(status.follow))} kind={null} />;
}

/** The state's word on the title line, in the card colours of that state. */
export function remoteStatusClass(status: RemoteCardStatus): string {
  return status.kind === "followed"
    ? agentCardStateTextClass(attention(remoteFollowState(status.follow)))
    : "text-muted-foreground";
}
