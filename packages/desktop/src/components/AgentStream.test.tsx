import type { ComponentProps } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@/test-utils";
import { AgentStream as Stream } from "./AgentStream";
import { TranscriptScroll } from "./transcript-list/transcript-scroll";
import type { AgentBlockData } from "@/types/agent-block";

// Break the AgentBlock → TaskAgentBlock → AgentStreamItem → AgentBlock import
// cycle before `importActual("./AgentBlock")` below pulls it: loading the real
// TaskAgentBlock re-enters AgentBlock mid-mock and leaves the AgentBlock export
// unresolved, so AgentStreamItem renders nothing. Subagent panels aren't
// exercised here, so a stub is enough.
vi.mock("./TaskAgentBlock", () => ({ TaskAgentBlock: () => null }));

// ToolSummaryBlock (summary-mode recap) adds the same AgentBlock →
// ToolSummaryBlock → AgentStreamItem → AgentBlock cycle; stub it for the same
// reason. Summary rendering is covered by agentStreamSummary.test.ts.
vi.mock("./agent-session/ToolSummaryBlock", () => ({ ToolSummaryBlock: () => null }));

// Per-block render counts captured by the AgentBlock mock. Tests that care
// about the memoisation of `AgentStreamItem` read this map after re-rendering.
const blockRenderCounts = new Map<string, number>();
/** Blocks last rendered as receiving stream chunks. */
const streamingBlocks = new Set<string>();

vi.mock("./AgentBlock", async () => {
  const actual = await vi.importActual<typeof import("./AgentBlock")>("./AgentBlock");
  return {
    ...actual,
    AgentBlock: ({ block, isStreaming }: { block: AgentBlockData; isStreaming?: boolean }) => {
      if (isStreaming) streamingBlocks.add(block.id);
      else streamingBlocks.delete(block.id);
      blockRenderCounts.set(block.id, (blockRenderCounts.get(block.id) ?? 0) + 1);
      return <div data-testid={`block-${block.id}`}>{block.content}</div>;
    },
  };
});

const transcript = new TranscriptScroll();

function AgentStream(props: Omit<ComponentProps<typeof Stream>, "transcript">) {
  return <Stream {...props} transcript={transcript} />;
}

function makeBlock(
  id: string,
  content: string,
  type: AgentBlockData["type"] = "text",
): AgentBlockData {
  return { id, type, content };
}

describe("AgentStream", () => {
  beforeEach(() => {
    blockRenderCounts.clear();
    streamingBlocks.clear();
  });

  it("renders blocks", () => {
    render(<AgentStream blocks={[makeBlock("1", "Hello"), makeBlock("2", "World")]} />);
    expect(screen.getByTestId("block-1")).toBeInTheDocument();
    expect(screen.getByTestId("block-2")).toBeInTheDocument();
  });

  it("renders empty stream without crashing", () => {
    const { container } = render(<AgentStream blocks={[]} />);
    expect(container).toBeInTheDocument();
  });

  it("keeps the prompt rail's lane while the rail is off, so the text stays wrapped as it was", () => {
    const { container } = render(
      <AgentStream blocks={[makeBlock("1", "Hello")]} messageNavigator={null} railLane />,
    );
    expect(container.querySelector("[data-rich-copy]")).toHaveClass("[--stream-inline-end:20px]");
  });

  it("shows streaming cursor when a turn is active", () => {
    render(
      <AgentStream
        blocks={[makeBlock("1", "Some output", "tool_call")]}
        isStreaming
        lifecycle={{ phase: "active" }}
      />,
    );
    expect(screen.getByText("█")).toBeInTheDocument();
  });

  it("shows cursor when active with no blocks", () => {
    render(<AgentStream blocks={[]} isStreaming lifecycle={{ phase: "active" }} />);
    expect(screen.getByText("█")).toBeInTheDocument();
  });

  it("hides streaming cursor when disabled", () => {
    render(
      <AgentStream
        blocks={[]}
        isStreaming
        lifecycle={{ phase: "active" }}
        showStreamingIndicator={false}
      />,
    );
    expect(screen.queryByText("█")).not.toBeInTheDocument();
  });

  it("renders a turn's persisted closing line with timings that add up", () => {
    const createdAt = "2026-02-22T10:30:00Z";
    const blocks: AgentBlockData[] = [
      { ...makeBlock("0", "Do it", "user_message"), createdAt },
      { ...makeBlock("1", "Done"), createdAt, model: "claude-sonnet-4-6" },
      makeBlock(
        "2",
        JSON.stringify({
          totalMs: 65_030,
          waitingMs: 4_967,
          agentMs: 60_063,
          models: ["claude-sonnet-4-6"],
        }),
        "turn_summary",
      ),
    ];
    const { container } = render(<AgentStream blocks={blocks} />);
    const footer = container.querySelector("[data-turn-footer]");
    expect(footer).toHaveTextContent(
      "Worked - claude-sonnet-4-6 - 1m 5s - Waiting 4s - Agent 1m 1s",
    );
    // Said once, on the closing line — never over each reply.
    expect(screen.getAllByText("claude-sonnet-4-6")).toHaveLength(1);
  });

  it("marks a model switch the CLI reported with a divider", () => {
    const createdAt = "2026-02-22T10:30:00Z";
    const blocks: AgentBlockData[] = [
      { ...makeBlock("0", "Do it", "user_message"), createdAt },
      makeBlock(
        "1",
        JSON.stringify({ from: "claude-opus-5-5", to: "claude-sonnet-5-5" }),
        "model_switch",
      ),
      { ...makeBlock("2", "Sure"), createdAt, model: "claude-sonnet-5-5" },
    ];
    render(<AgentStream blocks={blocks} />);
    const divider = screen.getByRole("note");
    expect(divider).toHaveTextContent("claude-opus-5-5 → claude-sonnet-5-5");
    const position = divider.compareDocumentPosition(screen.getByTestId("block-2"));
    expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("derives no model divider from the replies themselves", () => {
    const blocks: AgentBlockData[] = [
      { ...makeBlock("1", "On it"), model: "claude-opus-5-5" },
      { ...makeBlock("2", "Sure"), model: "claude-sonnet-5-5" },
    ];
    render(<AgentStream blocks={blocks} />);
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("renders 'User' header for user_message blocks", () => {
    const block: AgentBlockData = {
      ...makeBlock("1", "Hi there", "user_message"),
      createdAt: "2026-02-22T10:30:00Z",
    };
    render(<AgentStream blocks={[block]} />);
    expect(screen.getByText("User")).toBeInTheDocument();
  });

  it("suppresses the user header for session replies", () => {
    const block: AgentBlockData = {
      ...makeBlock(
        "1",
        '<cadencr-reply from-session="3291" from-feature="1780" from-feature-title="QA reply routing" from-project="6" status="completed" link="spawned" request-message-id="1959337">\nREPLY_ROUTING_SUCCESS\n</cadencr-reply>',
        "user_message",
      ),
      createdAt: "2026-07-11T06:38:00Z",
      origin: { originKind: "session_generated", sourceSessionId: 3291 },
    };

    render(<AgentStream blocks={[block]} />);

    expect(screen.queryByText("User")).toBeNull();
  });

  it("draws no closing line the backend did not persist", () => {
    const block: AgentBlockData = {
      ...makeBlock("1", "Hello"),
      createdAt: "2026-02-22T10:30:00Z",
      model: "claude-sonnet-4-6",
    };
    const { container } = render(<AgentStream blocks={[block]} />);
    expect(container.querySelector("[data-turn-footer]")).toBeNull();
    expect(screen.queryByText("claude-sonnet-4-6")).toBeNull();
  });

  it("does not show streaming indicator when not streaming", () => {
    render(<AgentStream blocks={[makeBlock("1", "Done output")]} isStreaming={false} />);
    expect(screen.queryByText(/\.\.\./)).not.toBeInTheDocument();
  });

  it("filters out blocks with parentToolUseId", () => {
    const parentBlock = makeBlock("1", "Parent");
    const childBlock: AgentBlockData = {
      ...makeBlock("2", "Child"),
      parentToolUseId: "parent-id",
    };
    render(<AgentStream blocks={[parentBlock, childBlock]} />);
    expect(screen.getByTestId("block-1")).toBeInTheDocument();
    expect(screen.queryByTestId("block-2")).not.toBeInTheDocument();
  });

  it("filters hidden blocks without merging neighboring visible rows", () => {
    const createdAt = "2026-04-12T12:09:36Z";
    const blocks: AgentBlockData[] = [
      { ...makeBlock("1", "Hello "), createdAt, model: "openai/gpt-5.3-codex" },
      { ...makeBlock("2", "ignored", "tool_result"), sourceToolName: "Read" },
      { ...makeBlock("3", "world"), createdAt, model: "openai/gpt-5.3-codex" },
    ];
    render(<AgentStream blocks={blocks} />);
    expect(screen.getByTestId("block-1")).toHaveTextContent("Hello");
    expect(screen.queryByTestId("block-2")).not.toBeInTheDocument();
    expect(screen.getByTestId("block-3")).toHaveTextContent("world");
  });

  it("does not coalesce text blocks from different timestamps", () => {
    const blocks: AgentBlockData[] = [
      {
        ...makeBlock("1", "First"),
        createdAt: "2026-04-12T12:09:36Z",
        model: "openai/gpt-5.3-codex",
      },
      {
        ...makeBlock("2", "Second"),
        createdAt: "2026-04-12T12:10:01Z",
        model: "openai/gpt-5.3-codex",
      },
    ];

    render(<AgentStream blocks={blocks} />);

    expect(screen.getByTestId("block-1")).toBeInTheDocument();
    expect(screen.getByTestId("block-2")).toBeInTheDocument();
  });

  it("renders unloaded history as a row before the rows it leads to", () => {
    const trackRow = vi.fn(() => () => {});
    const { container } = render(
      <AgentStream
        blocks={[makeBlock("msg-10", "First"), makeBlock("msg-500", "Latest")]}
        historyGaps={[{ id: "g1", afterId: 10, beforeId: 500 }]}
        historyGapStatus={{ fillingGapId: "g1", failures: new Map(), retry: vi.fn(), trackRow }}
      />,
    );

    const rows = [...container.querySelectorAll("[data-testid^='block-'], [data-history-gap-id]")];
    // The view follows the end: what precedes the gap waits for the reader.
    expect(rows.map((row) => row.getAttribute("data-testid") ?? "gap")).toEqual([
      "gap",
      "block-msg-500",
    ]);
    expect(screen.getByRole("status")).toHaveTextContent("Loading messages…");
    // The row registers itself with the filler, which loads it as it nears the view.
    expect(trackRow).toHaveBeenCalledWith(container.querySelector("[data-history-gap-id]"));
  });

  it("says why a gap failed to load and offers a retry", () => {
    const retry = vi.fn();
    render(
      <AgentStream
        blocks={[makeBlock("msg-500", "Latest")]}
        historyGaps={[{ id: "g1", afterId: null, beforeId: 500 }]}
        historyGapStatus={{
          fillingGapId: null,
          failures: new Map([["g1", "Service unavailable"]]),
          retry,
          trackRow: vi.fn(() => () => {}),
        }}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("Service unavailable");
    screen.getByRole("button", { name: "Retry" }).click();
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("shows a new conversation's prompt and first steps in the commit they land in", () => {
    const prompt = makeBlock("0", "Hi", "user_message");
    const { rerender } = render(<AgentStream blocks={[prompt]} isStreaming />);
    expect(screen.getByTestId("block-0")).toBeVisible();
    rerender(<AgentStream blocks={[prompt, makeBlock("r1", "step")]} isStreaming />);
    expect(screen.getByTestId("block-0")).toBeVisible();
    expect(screen.getByTestId("block-r1")).toBeVisible();
  });

  it("keeps streaming the reply that grows above a prompt sent mid-turn", () => {
    const prompt = makeBlock("p1", "go", "user_message");
    const followUp = makeBlock("p2", "and this", "user_message");
    const { rerender } = render(
      <AgentStream blocks={[prompt, makeBlock("r1", "step")]} isStreaming />,
    );
    rerender(<AgentStream blocks={[prompt, makeBlock("r1", "step two"), followUp]} isStreaming />);
    expect(streamingBlocks).toEqual(new Set(["r1"]));
  });

  it("does not re-render unchanged AgentStreamItem blocks during streaming", () => {
    const block1 = makeBlock("1", "First");
    const block2 = makeBlock("2", "Second");
    const block3 = makeBlock("3", "Third");

    const { rerender } = render(<AgentStream blocks={[block1, block2, block3]} isStreaming />);

    expect(blockRenderCounts.get("1")).toBe(1);
    expect(blockRenderCounts.get("2")).toBe(1);
    expect(blockRenderCounts.get("3")).toBe(1);

    // Simulate a streaming chunk: only block 3 grows. Blocks 1 and 2 keep
    // their original references so their AgentStreamItem props are stable.
    const block3Updated: AgentBlockData = { ...block3, content: "Third — more" };
    rerender(<AgentStream blocks={[block1, block2, block3Updated]} isStreaming />);

    expect(blockRenderCounts.get("1")).toBe(1);
    expect(blockRenderCounts.get("2")).toBe(1);
    expect(blockRenderCounts.get("3")).toBe(2);
  });
});
