import { memo, useCallback, useMemo, useRef, type ReactElement } from "react";
import { FeatureHierarchyGutter } from "@/components/FeatureHierarchyGutter";
import { FeatureRowBody } from "@/components/FeatureRowBody";
import { ConversationRowSurface } from "@/components/row-details/ConversationRowSurface";
import { ProjectBadge } from "@/components/ProjectBadge";
import { RemoteConversationRowMenu } from "@/components/RemoteConversationRowMenu";
import { openFeatureRowOnKey } from "@/components/ProjectFeatureRow";
import {
  useIsRemoteConversationOpen,
  useOpenRemoteConversation,
} from "@/lib/mesh/remote-conversation-route";
import type { RemoteConversation } from "@/lib/mesh/sidebar-merge";
import { deriveAttention, type Attention } from "@/lib/sidebar-attention";
import type { LiveAgentStatus } from "@/types/agent";
import { cn } from "@/lib/utils";
import { selectRemoteFeatureStatus, useRemoteStatusStore } from "@/stores/remote-status-store";

/** What this machine does not follow of another one's conversations. */
const UNKNOWN_HERE = {
  liveTitle: undefined,
  worktree: undefined,
  prStatus: undefined,
  gitStats: undefined,
  runningSubagentCount: 0,
  shellCount: 0,
  browserCount: 0,
  downloadCount: 0,
  ports: [] as readonly never[],
};

/** A remote conversation's live status on its machine; idle while that machine is offline. */
export function useRemoteConversationStatus(conversation: RemoteConversation): LiveAgentStatus {
  const status = useRemoteStatusStore((state) =>
    selectRemoteFeatureStatus(state, conversation.nodeId, conversation.featureId),
  );
  return conversation.offline ? "idle" : status;
}

interface RemoteConversationRowProps {
  conversation: RemoteConversation;
  /** Block rows (lenses) lead with their project's badge, tree rows with their indent. */
  variant: "block" | "tree";
}

/**
 * A conversation that runs on another machine: the very row the sidebar
 * renders (`FeatureRowBody`), fed from that machine (status from its socket,
 * summary from its API) and keyed by uuid. It opens the conversation on its
 * machine. Its context menu holds the local row's entries, those acting on
 * this machine greyed (`RemoteConversationRowMenu`); the hover and keyboard
 * row actions (archive, pin, label) are left out. Its machine offline, it
 * shows dimmed, last known.
 */
export const RemoteConversationRow = memo(function RemoteConversationRow({
  conversation,
  variant,
}: RemoteConversationRowProps): ReactElement {
  const { feature } = conversation;
  const status = useRemoteConversationStatus(conversation);
  const isActive = useIsRemoteConversationOpen(conversation.uuid);
  const attention = useMemo<Attention>(
    () => deriveAttention({ featureId: conversation.rowId, status, mark: "none" }),
    [conversation.rowId, status],
  );
  const open = useOpenRemoteConversation();
  const select = useCallback(() => open(conversation), [conversation, open]);
  const noop = useCallback(() => undefined, []);
  const rowRef = useRef<HTMLDivElement>(null);
  return (
    <ConversationRowSurface
      rowRef={rowRef}
      details={{ feature, attention, ...UNKNOWN_HERE, onOpenPort: noop }}
      menu={<RemoteConversationRowMenu conversation={conversation} onOpen={select} />}
      onOpenConversation={select}
    >
      <div
        ref={rowRef}
        role="button"
        tabIndex={0}
        data-remote-conversation={conversation.uuid}
        data-machine-id={conversation.nodeId}
        data-offline={conversation.offline || undefined}
        className={cn(
          "sidebar-row relative flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md outline-none transition-colors hover:bg-sidebar-accent focus-visible:bg-sidebar-accent",
          variant === "block" ? "pl-2 pr-1.5" : "px-1.5",
          isActive && "bg-sidebar-accent",
          conversation.offline && "opacity-60",
        )}
        onClick={(event) => {
          if (isActive || event.detail > 1) return;
          select();
        }}
        onKeyDown={(event) => openFeatureRowOnKey(event, select)}
      >
        {variant === "block" ? (
          <span className="flex h-6 shrink-0 items-center self-start">
            <ProjectBadge projectId={feature.project_id} />
          </span>
        ) : (
          <FeatureHierarchyGutter depth={0} />
        )}
        <FeatureRowBody
          feature={feature}
          {...UNKNOWN_HERE}
          isAutoNaming={false}
          isArchived={false}
          hasWorktree={false}
          attention={attention}
          isActive={isActive}
          onOpenConversation={select}
          onOpenPort={noop}
        />
      </div>
    </ConversationRowSurface>
  );
});
