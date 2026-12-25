import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationMatch } from "@/lib/conversation-search/matches";
import {
  sessionReplyKey,
  useSessionReplyExpansionStore,
} from "@/stores/session-reply-expansion-store";
import type { AgentBlockData } from "@/types/agent-block";
import type { DisplayItem } from "@/types/agent-stream";
import { TranscriptScroll } from "@/components/transcript-list/transcript-scroll";
import { ConversationSearch } from "./ConversationSearch";

const search = vi.hoisted(() => ({
  activeMatch: null as ConversationMatch | null,
  matchedQuery: "fox",
}));

vi.mock("@/hooks/useConversationSearch", () => ({
  useConversationSearch: () => ({ isOpen: false, ...search }),
}));

const reply: AgentBlockData = {
  id: "msg-7",
  type: "user_message",
  content: "",
  origin: { originKind: "session_generated" },
};
const typed: AgentBlockData = { id: "msg-8", type: "user_message", content: "" };
const items: DisplayItem[] = [reply, typed].map((block) => ({
  kind: "block",
  key: block.id,
  block,
}));

const transcript = new TranscriptScroll();

function searchOn(rowIndex: number, occurrenceInBlock: number) {
  search.activeMatch = { blockId: items[rowIndex].key, rowIndex, occurrenceInBlock };
  return (
    <ConversationSearch
      // A new list each time, like a transcript that streams while searched.
      items={[...items]}
      enabled
      transcript={transcript}
    />
  );
}

const isOpen = (block: AgentBlockData): boolean =>
  useSessionReplyExpansionStore.getState().expanded.has(sessionReplyKey(null, block));
const foldBack = (): void =>
  useSessionReplyExpansionStore.getState().setExpanded(sessionReplyKey(null, reply), false);

beforeEach(() => {
  search.activeMatch = null;
  search.matchedQuery = "fox";
  useSessionReplyExpansionStore.setState({ expanded: new Set() });
});

describe("ConversationSearch", () => {
  it("opens the reply a hit is in, once per hit", () => {
    const { rerender } = render(searchOn(0, 0));
    expect(isOpen(reply)).toBe(true);

    foldBack();
    rerender(searchOn(0, 0));
    expect(isOpen(reply)).toBe(false);

    rerender(searchOn(0, 1));
    expect(isOpen(reply)).toBe(true);

    foldBack();
    search.matchedQuery = "foxes";
    rerender(searchOn(0, 1));
    expect(isOpen(reply)).toBe(true);
  });

  it("leaves the person's own messages alone", () => {
    render(searchOn(1, 0));
    expect(isOpen(typed)).toBe(false);
  });
});
