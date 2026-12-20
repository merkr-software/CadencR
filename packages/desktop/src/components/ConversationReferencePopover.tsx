import { memo, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { Loader2Icon } from "lucide-react";
import { FeatureStatus } from "@/api/generated";
import { HighlightedText } from "@/components/command-palette/PaletteText";
import { ConversationStatus } from "@/components/ConversationStatus";
import { conversationLabel } from "@/components/prompt-editor/prompt-syntax";
import type { ConversationReferenceItem } from "@/hooks/useConversationReference";
import { useAttentionIndex } from "@/hooks/useAttentionIndex";
import { apiErrorMessage } from "@/lib/api-errors";
import { foldText, type MatchRange } from "@/lib/command-palette/palette-score";
import { parseUTCDateTime } from "@/lib/date-utils";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { AttentionState } from "@/lib/sidebar-attention";
import { formatSidebarRelativeTime } from "@/lib/sidebar-time";
import { ProjectBadge } from "./ProjectBadge";
import {
  ComposerPopover,
  ComposerPopoverMeta,
  ComposerPopoverOption,
} from "./composer/ComposerPopover";
import type { PickerPhase } from "./composer/picker/usePicker";

interface ConversationReferencePopoverProps {
  listId: string;
  query: string;
  phase: PickerPhase;
  items: readonly ConversationReferenceItem[];
  /** -1 while no conversation is active. */
  selectedIndex: number;
  error: unknown;
  disabled: boolean;
  onSelect: (item: ConversationReferenceItem) => void;
  maxHeight?: number;
}

/** What each conversation waits for, which the search does not return. */
function useAttentionStates(): ReadonlyMap<number, AttentionState> {
  const entries = useAttentionIndex();
  return useMemo(() => new Map(entries.map((entry) => [entry.featureId, entry.state])), [entries]);
}

function queryRanges(title: string, query: string): readonly MatchRange[] {
  const at = query === "" ? -1 : foldText(title).indexOf(foldText(query));
  return at === -1 ? [] : [[at, at + query.length]];
}

const ConversationReferenceRow = memo(function ConversationReferenceRow({
  listId,
  index,
  item,
  query,
  attention,
  time,
  selected,
  onSelect,
}: {
  listId: string;
  index: number;
  item: ConversationReferenceItem;
  query: string;
  attention: AttentionState;
  time: string | null;
  selected: boolean;
  onSelect: (item: ConversationReferenceItem) => void;
}): ReactElement {
  return (
    <ComposerPopoverOption
      listId={listId}
      index={index}
      selected={selected}
      title={conversationLabel(item.project_name, item.feature_title)}
      onSelect={() => onSelect(item)}
    >
      <span className="flex size-4 shrink-0 items-center justify-center">
        <ConversationStatus
          featureId={item.feature_id}
          state={attention}
          archived={item.feature_status === FeatureStatus.archived}
        />
      </span>
      <span className="composer-picker-name min-w-0 truncate font-medium">
        <HighlightedText
          text={item.feature_title}
          ranges={queryRanges(item.feature_title, query)}
        />
      </span>
      <ComposerPopoverMeta className="flex max-w-[35%] shrink-0 items-center gap-1.5">
        <ProjectBadge projectId={item.project_id} size="xs" />
        <span className="min-w-0 truncate">{item.project_name}</span>
      </ComposerPopoverMeta>
      {time && (
        <ComposerPopoverMeta className="ml-auto shrink-0 pl-2 text-[11px] tabular-nums">
          {time}
        </ComposerPopoverMeta>
      )}
    </ComposerPopoverOption>
  );
});

export function ConversationReferencePopover({
  listId,
  query,
  phase,
  items,
  selectedIndex,
  error,
  disabled,
  onSelect,
  maxHeight,
}: ConversationReferencePopoverProps): ReactElement {
  const { t } = useUiTranslation();
  const attention = useAttentionStates();
  const [now] = useState(Date.now);
  let status: ReactNode = null;
  if (disabled) {
    status = t(
      "conversation.conversationReferencePopover.enableTheWorkspaceMcpInSettingsMcpToReferenceConversations",
      "Enable the workspace MCP in Settings → MCP to reference conversations.",
    );
  } else if (items.length === 0 && phase === "pending") {
    status = (
      <>
        <Loader2Icon className="size-3 animate-spin" />
        {t(
          "conversation.conversationReferencePopover.loadingConversations",
          "Loading conversations…",
        )}
      </>
    );
  } else if (items.length === 0 && phase === "ready") {
    status =
      query === ""
        ? t(
            "conversation.conversationReferencePopover.noMatchingConversations",
            "No matching conversations",
          )
        : t(
            "conversation.conversationReferencePopover.noMatch",
            "No conversation matches “{{query}}”",
            { query },
          );
  }
  return (
    <ComposerPopover
      listId={listId}
      label={t("conversation.conversationReferencePopover.conversations", "Conversations")}
      status={status}
      notice={
        error
          ? apiErrorMessage(
              error,
              t(
                "conversation.conversationReferencePopover.couldNotLoadConversations",
                "Could not load conversations",
              ),
            )
          : null
      }
      busy={phase === "pending"}
      selectedIndex={selectedIndex}
      maxHeight={maxHeight}
    >
      {items.map((item, index) => {
        const { last_message_at: lastMessageAt } = item;
        return (
          <ConversationReferenceRow
            key={item.feature_id}
            listId={listId}
            index={index}
            item={item}
            query={query}
            attention={attention.get(item.feature_id) ?? "idle"}
            time={
              lastMessageAt ? formatSidebarRelativeTime(parseUTCDateTime(lastMessageAt), now) : null
            }
            selected={index === selectedIndex}
            onSelect={onSelect}
          />
        );
      })}
    </ComposerPopover>
  );
}
