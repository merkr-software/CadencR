import { useMemo, type ReactElement } from "react";
import { Virtuoso } from "react-virtuoso";
import { RemoteConversationRow } from "@/components/RemoteConversationRow";
import { useSidebarVirtualList } from "@/hooks/useVirtualFeatureFocus";
import type { RemoteConversation } from "@/lib/mesh/sidebar-merge";

/** Past this many rows a project's remote conversations mount only near the viewport. */
const VIRTUALIZE_ABOVE = 20;

/**
 * Another machine's conversations under a project. A few mount as plain
 * rows; a machine with many has them virtualized in the sidebar's scroll
 * area, as this machine's own long lists are, so rows (and the summary
 * reads they start) below the viewport wait until they come near it.
 */
export function RemoteConversationRows({
  conversations,
}: {
  conversations: readonly RemoteConversation[];
}): ReactElement {
  if (conversations.length > VIRTUALIZE_ABOVE) {
    return <VirtualRemoteConversationRows conversations={conversations} />;
  }
  return (
    <>
      {conversations.map((conversation) => (
        <RemoteConversationRow key={conversation.uuid} conversation={conversation} variant="tree" />
      ))}
    </>
  );
}

function VirtualRemoteConversationRows({
  conversations,
}: {
  conversations: readonly RemoteConversation[];
}): ReactElement {
  const rowIds = useMemo(
    () => conversations.map((conversation) => conversation.rowId),
    [conversations],
  );
  const list = useSidebarVirtualList(rowIds, null, false, "data-remote-row-index");
  return (
    <div ref={list.wrapperRef} data-remote-rows-virtual className="flex flex-col gap-0.5">
      {list.scrollParent ? (
        <Virtuoso
          ref={list.virtuosoRef}
          customScrollParent={list.scrollParent}
          data={conversations}
          computeItemKey={remoteRowKey}
          rangeChanged={list.handleRangeChanged}
          increaseViewportBy={144}
          itemContent={remoteRowContent}
        />
      ) : null}
    </div>
  );
}

function remoteRowKey(_index: number, conversation: RemoteConversation): string {
  return conversation.uuid;
}

function remoteRowContent(index: number, conversation: RemoteConversation): ReactElement {
  return (
    <div data-remote-row-index={index} className="pb-0.5">
      <RemoteConversationRow conversation={conversation} variant="tree" />
    </div>
  );
}
