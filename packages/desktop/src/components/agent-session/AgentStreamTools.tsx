import { memo, type ReactElement } from "react";
import type { TranscriptScroll } from "@/components/transcript-list/transcript-scroll";
import type { AgentBlockData } from "@/types/agent-block";
import type { DisplayItem } from "@/types/agent-stream";
import { ConversationSearch } from "./ConversationSearch";
import { MessageNavigator } from "./MessageNavigator";
import type { MessageNavigatorControls } from "./useMessageNavigator";
import { useSubagentCardsStream } from "./subagent-reveal";
import { useTranscriptReveal } from "./useTranscriptReveal";

interface AgentStreamToolsProps {
  items: DisplayItem[];
  toolResultMap: Map<string, AgentBlockData>;
  transcript: TranscriptScroll;
  /** Agent tab focused: gates ⌘F search and the navigator's ⌥↑ / ⌥↓. */
  shortcutsEnabled: boolean;
  /** Null hides the prompt rail (Settings → Appearance → Agent transcript). */
  messageNavigator: MessageNavigatorControls | null;
  /** Loads a message still in unloaded history, for a reveal; null when nothing can. */
  loadMessage: ((messageId: number) => Promise<boolean>) | null;
  /** Block holding the active search match, or null. */
  onSearchBlockChange: (blockId: string | null) => void;
}

/**
 * What finds and jumps through the transcript: ⌘F search, the prompt rail, the
 * cards' link behind the composer's agent list, and what the Home tab asks to see.
 */
export const AgentStreamTools = memo(function AgentStreamTools({
  items,
  toolResultMap,
  transcript,
  shortcutsEnabled,
  messageNavigator,
  loadMessage,
  onSearchBlockChange,
}: AgentStreamToolsProps): ReactElement {
  useSubagentCardsStream(items);
  useTranscriptReveal({ items, transcript, loadMessage });
  return (
    <>
      {shortcutsEnabled && (
        <ConversationSearch
          enabled
          items={items}
          toolResultMap={toolResultMap}
          transcript={transcript}
          onActiveBlockChange={onSearchBlockChange}
        />
      )}
      {messageNavigator && (
        <MessageNavigator
          items={items}
          controls={messageNavigator}
          shortcutsEnabled={shortcutsEnabled}
        />
      )}
    </>
  );
});
