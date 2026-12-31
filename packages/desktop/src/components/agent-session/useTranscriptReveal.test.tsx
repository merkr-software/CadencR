import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptScroll } from "@/components/transcript-list/transcript-scroll";
import {
  requestTranscriptReveal,
  useTranscriptRevealStore,
  type TranscriptTarget,
} from "@/stores/view-request-store";
import { renderHook, waitFor } from "@/test-utils";
import type { AgentBlockData } from "@/types/agent-block";
import type { DisplayItem } from "@/types/agent-stream";
import { SubagentLinkContext } from "./subagent-reveal";
import { findMessageRow, useTranscriptReveal } from "./useTranscriptReveal";

const FEATURE = 7;

const mocks = vi.hoisted(() => ({ jumpToRow: vi.fn(), info: vi.fn(), error: vi.fn() }));

vi.mock("./agent-session-context", () => ({ useAgentSessionContext: () => ({ featureId: 7 }) }));
vi.mock("./message-navigator-scroll", () => ({ jumpToRow: mocks.jumpToRow }));
vi.mock("@/lib/toast", () => ({ toast: { info: mocks.info, error: mocks.error } }));

function block(messageDbId: number): AgentBlockData {
  return { id: `block-${messageDbId}`, type: "text", content: "", messageDbId } as AgentBlockData;
}

const ITEMS: readonly DisplayItem[] = [
  { kind: "launch", key: "launch", live: false },
  { kind: "block", key: "row-1", block: block(1) },
  { kind: "flow", key: "row-2", blocks: [block(2), block(3)] },
];

const transcript = {} as TranscriptScroll;

function mount(options: {
  items?: readonly DisplayItem[];
  loadMessage?: (messageId: number) => Promise<boolean>;
  revealCard?: (toolUseId: string) => boolean;
}) {
  const { items = ITEMS, loadMessage, revealCard = () => true } = options;
  return renderHook(
    (props: { items: readonly DisplayItem[] }) =>
      useTranscriptReveal({ items: props.items, transcript, loadMessage: loadMessage ?? null }),
    {
      initialProps: { items },
      wrapper: ({ children }) => (
        <SubagentLinkContext value={{ cards: { reveal: revealCard }, transcript } as never}>
          {children}
        </SubagentLinkContext>
      ),
    },
  );
}

const ask = (target: TranscriptTarget): void => requestTranscriptReveal(FEATURE, target);

describe("findMessageRow", () => {
  it("finds a message folded in a finished turn's summary, at any depth", () => {
    const card = { ...block(5), childBlocks: [block(6)] };
    const summary = { id: "s", type: "tool_summary", content: "", childBlocks: [block(4), card] };
    const items: DisplayItem[] = [
      { kind: "block", key: "recap", block: summary as AgentBlockData },
    ];
    expect(findMessageRow(items, 4)).toBe("recap");
    expect(findMessageRow(items, 6)).toBe("recap");
  });

  it("finds a message in its own row, or among the calls folded in a flow", () => {
    expect(findMessageRow(ITEMS, 1)).toBe("row-1");
    expect(findMessageRow(ITEMS, 3)).toBe("row-2");
    expect(findMessageRow(ITEMS, 9)).toBeNull();
  });
});

describe("useTranscriptReveal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useTranscriptRevealStore.setState({ request: null });
  });
  afterEach(() => vi.useRealTimers());

  it("brings a loaded message into view, once", () => {
    ask({ kind: "message", messageId: 3 });
    const { rerender } = mount({});
    expect(mocks.jumpToRow).toHaveBeenCalledWith(expect.objectContaining({ rowKey: "row-2" }));
    rerender({ items: [...ITEMS] });
    expect(mocks.jumpToRow).toHaveBeenCalledTimes(1);
    expect(useTranscriptRevealStore.getState().request).toBeNull();
  });

  it("loads an older message first, and shows it when its row arrives", async () => {
    const loadMessage = vi.fn(() => Promise.resolve(true));
    ask({ kind: "message", messageId: 9 });
    const { rerender } = mount({ loadMessage });
    expect(loadMessage).toHaveBeenCalledExactlyOnceWith(9);
    expect(mocks.jumpToRow).not.toHaveBeenCalled();
    await Promise.resolve();
    rerender({ items: [{ kind: "block", key: "row-9", block: block(9) }, ...ITEMS] });
    expect(mocks.jumpToRow).toHaveBeenCalledWith(expect.objectContaining({ rowKey: "row-9" }));
    expect(loadMessage).toHaveBeenCalledTimes(1);
  });

  it("says so when the message is loaded but nothing shows it", async () => {
    vi.useFakeTimers();
    ask({ kind: "message", messageId: 9 });
    mount({ loadMessage: () => Promise.resolve(true) });
    await vi.advanceTimersByTimeAsync(900);
    expect(mocks.info).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(mocks.info).toHaveBeenCalledTimes(1);
    expect(useTranscriptRevealStore.getState().request).toBeNull();
  });

  it("says when the message is gone, or could not be loaded", async () => {
    ask({ kind: "message", messageId: 9 });
    const { unmount } = mount({ loadMessage: () => Promise.resolve(false) });
    await waitFor(() => expect(mocks.info).toHaveBeenCalledTimes(1));
    expect(useTranscriptRevealStore.getState().request).toBeNull();
    unmount();

    ask({ kind: "message", messageId: 9 });
    mount({ loadMessage: () => Promise.reject(new Error("offline")) });
    await waitFor(() => expect(mocks.error).toHaveBeenCalledTimes(1));
  });

  it("opens a sub-agent's card, and says when it is not loaded", () => {
    const revealCard = vi.fn(() => true);
    ask({ kind: "subagent", toolUseId: "toolu_1" });
    const { unmount } = mount({ revealCard });
    expect(revealCard).toHaveBeenCalledWith("toolu_1");
    expect(mocks.info).not.toHaveBeenCalled();
    unmount();

    ask({ kind: "subagent", toolUseId: "toolu_2" });
    mount({ revealCard: () => false });
    expect(mocks.info).toHaveBeenCalledTimes(1);
  });

  it("leaves the reader alone when the request is old, or another conversation's", () => {
    vi.useFakeTimers();
    ask({ kind: "message", messageId: 1 });
    vi.advanceTimersByTime(60_000);
    mount({});
    expect(mocks.jumpToRow).not.toHaveBeenCalled();
    expect(useTranscriptRevealStore.getState().request).toBeNull();

    requestTranscriptReveal(FEATURE + 1, { kind: "message", messageId: 1 });
    mount({});
    expect(mocks.jumpToRow).not.toHaveBeenCalled();
    expect(useTranscriptRevealStore.getState().request).not.toBeNull();
  });
});
