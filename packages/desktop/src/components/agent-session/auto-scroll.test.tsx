import { describe, it, expect, vi, beforeEach } from "vitest";
import { forwardRef, useImperativeHandle, useRef, useState, type ForwardedRef } from "react";
import userEvent from "@testing-library/user-event";
import { act, fireEvent, screen, waitFor } from "@/test-utils";
import { AgentSession } from "./AgentSession";
import type { AgentBlockData } from "@/types/agent-block";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { createSessionEntry } from "@/stores/ws-session-types";
import {
  renderWithQueries,
  noVirtualSkills,
  noSessionSchedules,
} from "@/test-fixtures/render-with-queries";
import { rejectApiRequests } from "@/test/reject-api-requests";

const render = renderWithQueries(noSessionSchedules, noVirtualSkills);
beforeEach(rejectApiRequests);

// PromptEditor renders a contenteditable surface backed by CodeMirror, which
// jsdom can't drive. Swap in a real <textarea> so the send-flow test can
// type and trigger onSend.
vi.mock("../prompt-editor/PromptEditor", () => {
  const MockPromptEditor = forwardRef(function MockPromptEditor(
    {
      initialText,
      onChange,
      placeholder,
      disabled,
    }: {
      initialText?: string;
      onChange?: (text: string) => void;
      placeholder?: string;
      disabled?: boolean;
    },
    ref: ForwardedRef<{
      focus: () => void;
      clear: () => void;
      setText: (text: string) => void;
      getText: () => string;
    }>,
  ) {
    const [value, setValue] = useState(initialText ?? "");
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    useImperativeHandle(
      ref,
      () => ({
        focus: () => textareaRef.current?.focus(),
        clear: () => {
          setValue("");
          onChange?.("");
        },
        setText: (text: string) => {
          setValue(text);
          onChange?.(text);
        },
        getText: () => value,
      }),
      [onChange, value],
    );
    return (
      <textarea
        ref={textareaRef}
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
          onChange?.(event.target.value);
        }}
        placeholder={placeholder}
        disabled={disabled}
      />
    );
  });
  return { PromptEditor: MockPromptEditor };
});

vi.mock("@tanstack/react-hotkeys", () => ({
  useHotkeys: vi.fn(),
}));

vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useGetFeatureWorkingDir: vi.fn(() => ({ data: null })),
  useGetWorkspaceSetting: vi.fn(() => ({ data: null })),
  useListFiles: vi.fn(() => ({ data: [] })),
}));

vi.mock("@/api/agentRuntime", () => ({
  DEFAULT_CLAUDE_PROFILE_NAME: "default",
  useAgentCatalog: vi.fn(() => ({
    data: {
      default_provider: "claude_code",
      providers: [
        {
          id: "claude_code",
          label: "Claude",
          status: "available",
          models: [{ id: "opus", label: "Opus" }],
          default_model: "opus",
        },
      ],
    },
    isLoading: false,
  })),
  useClaudeCodeProfiles: vi.fn(() => ({
    data: {
      active: "default",
      profiles: [{ name: "bedrock", env: {} }],
    },
    isLoading: false,
    isError: false,
  })),
}));

vi.mock("@/hooks/usePromptDraft", () => ({
  usePromptDraft: vi.fn(() => ({ saveDraft: vi.fn(), initialDraft: null })),
}));

vi.mock("@/hooks/usePromptHistory", () => ({
  usePromptHistory: vi.fn(() => ({
    addEntry: vi.fn(),
    history: [],
    historyIndex: -1,
    navigateUp: vi.fn(() => null),
    navigateDown: vi.fn(() => null),
    resetNavigation: vi.fn(),
  })),
}));

vi.mock("@/hooks/useImageAttachments", () => ({
  useImageAttachments: vi.fn(() => ({
    attachments: [],
    addFiles: vi.fn(),
    removeAttachment: vi.fn(),
    clearAttachments: vi.fn(),
    restoreAttachments: vi.fn(),
    dragHandlers: {},
    isDragging: false,
  })),
}));

function makeBlock(id: string, content: string): AgentBlockData {
  return { id, type: "text", content };
}

function getAutoScrollButton(): HTMLElement {
  return screen.getByRole("button", { name: /auto-scroll/i });
}

function getScroller(): HTMLElement {
  return screen.getByTestId("agent-stream-scroller");
}

/** Give the scroller a viewport box, which picking the gap row to fill measures. */
function stubViewport(el: HTMLElement, height: number): void {
  el.getBoundingClientRect = () =>
    ({ left: 0, right: 100, top: 0, bottom: height, width: 100, height }) as DOMRect;
}

/** The first prompt, a gap of unloaded history, then the latest page. */
const GAP_BLOCKS = [makeBlock("msg-10", "First prompt"), makeBlock("msg-500", "Latest")];
const GAPS = [{ id: "g1", afterId: 10, beforeId: 500 }];

/** The reader scrolls to `distance` px above the transcript's end, where its offset is 0. */
function scrollTo(distance: number): void {
  const scroller = getScroller();
  scroller.scrollTop = -distance;
  fireEvent.scroll(scroller);
}

describe("AgentSession auto-scroll", () => {
  beforeEach(() => {
    // jsdom lays nothing out: a transcript without a height is a hidden one, and
    // one that does not overflow has no end to leave.
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(2000);
    Element.prototype.hasPointerCapture ??= vi.fn(() => false);
    Element.prototype.setPointerCapture ??= vi.fn();
    Element.prototype.releasePointerCapture ??= vi.fn();
    vi.clearAllMocks();
  });

  it("shows the auto-scroll chip and scrolls to bottom on click", async () => {
    const user = userEvent.setup();
    render(
      <AgentSession
        agentType="session"
        blocks={[makeBlock("1", "Hello")]}
        status="agent"
        onSend={vi.fn()}
        onStop={vi.fn()}
      />,
    );

    expect(getAutoScrollButton()).toHaveAttribute("aria-pressed", "true");
    // It opens the composer's instrument row, ahead of the mode control.
    const row = getAutoScrollButton().closest("[data-composer-instruments]");
    expect(row?.querySelector("button")).toBe(getAutoScrollButton());

    scrollTo(500);
    await user.click(getAutoScrollButton());
    expect(getScroller().scrollTop).toBe(0);
  });

  it("scrolling up stops following", () => {
    render(
      <AgentSession
        agentType="session"
        blocks={[makeBlock("1", "Hello")]}
        status="agent"
        onSend={vi.fn()}
        onStop={vi.fn()}
      />,
    );

    expect(getAutoScrollButton()).toHaveAttribute("aria-pressed", "true");

    scrollTo(400);
    expect(getAutoScrollButton()).toHaveAttribute("aria-pressed", "false");
  });

  it("returning to the bottom follows again", () => {
    render(
      <AgentSession
        agentType="session"
        blocks={[makeBlock("1", "Hello")]}
        status="agent"
        onSend={vi.fn()}
        onStop={vi.fn()}
      />,
    );

    scrollTo(400);
    expect(getAutoScrollButton()).toHaveAttribute("aria-pressed", "false");

    scrollTo(0);
    expect(getAutoScrollButton()).toHaveAttribute("aria-pressed", "true");
  });

  it("does not re-enable auto-scroll when the prompt is focused", async () => {
    const user = userEvent.setup();
    render(
      <AgentSession
        agentType="session"
        blocks={[makeBlock("1", "Hello")]}
        status="agent"
        onSend={vi.fn()}
        onStop={vi.fn()}
      />,
    );

    scrollTo(400);
    expect(getAutoScrollButton()).toHaveAttribute("aria-pressed", "false");

    await user.click(screen.getByRole("textbox"));
    expect(getAutoScrollButton()).toHaveAttribute("aria-pressed", "false");
  });

  it("the chip goes back to the bottom and follows again", async () => {
    const user = userEvent.setup();
    render(
      <AgentSession
        agentType="session"
        blocks={[makeBlock("1", "Hello")]}
        status="agent"
        onSend={vi.fn()}
        onStop={vi.fn()}
      />,
    );

    scrollTo(400);
    expect(getAutoScrollButton()).toHaveAttribute("aria-pressed", "false");

    await user.click(getAutoScrollButton());
    expect(getAutoScrollButton()).toHaveAttribute("aria-pressed", "true");
    expect(getScroller().scrollTop).toBe(0);
  });

  // Sending a message is an explicit user action — even if the user has
  // scrolled up, they want to see their prompt land at the bottom and the
  // reply stream below it. The send handler re-engages stick and pins.
  it("re-engages auto-scroll and pins to bottom when the user sends a message", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn(async () => {});
    render(
      <AgentSession
        agentType="session"
        blocks={[makeBlock("1", "Hello")]}
        status="idle"
        onSend={onSend}
        onStop={vi.fn()}
      />,
    );

    scrollTo(400);
    expect(getAutoScrollButton()).toHaveAttribute("aria-pressed", "false");

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Hi there" } });
    await user.click(screen.getByLabelText("Send message"));

    expect(onSend).toHaveBeenCalled();
    expect(getAutoScrollButton()).toHaveAttribute("aria-pressed", "true");
    expect(getScroller().scrollTop).toBe(0);
  });

  it("passes the selected Claude profile when sending the next prompt", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn(async () => {});
    render(
      <AgentSession
        agentType="session"
        blocks={[makeBlock("1", "Hello")]}
        status="idle"
        onSend={onSend}
        onStop={vi.fn()}
        selection={{ providerId: "claude_code", modelId: "opus" }}
        runtimeProvider="claude_code"
        runtimeSessionId="runtime-1"
      />,
    );

    // Session details live in the composer's "…" menu (no chip above the card).
    await user.click(screen.getByRole("button", { name: "More composer actions" }));
    await user.click(await screen.findByLabelText("Profile"));
    await user.click(screen.getByRole("option", { name: /bedrock/i }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Hi there" } });
    await user.click(screen.getByLabelText("Send message"));

    expect(onSend).toHaveBeenCalledWith("Hi there", undefined, "bedrock", undefined);
  });

  // Embedded Unified Agents cards disable the catalog, so the provider comes
  // from the session's hydrated selection rather than the Claude fallback.
  it.each([
    { providerId: "qa-fake-agent", modelId: "fake-small", profile: undefined },
    { providerId: "claude_code", modelId: "opus", profile: "default" },
  ])(
    "sends profile $profile from a catalog-less $providerId session",
    async ({ providerId, modelId, profile }) => {
      const user = userEvent.setup();
      const onSend = vi.fn(async () => {});
      const coldCatalog = { data: undefined, isLoading: false } as unknown as NonNullable<
        Parameters<typeof AgentSession>[0]["agentCatalog"]
      >;
      render(
        <AgentSession
          agentType="session"
          blocks={[makeBlock("1", "Hello")]}
          status="idle"
          onSend={onSend}
          onStop={vi.fn()}
          agentCatalog={coldCatalog}
          selection={{ providerId, modelId }}
          runtimeProvider={providerId}
        />,
      );

      fireEvent.change(screen.getByRole("textbox"), { target: { value: "Hi there" } });
      await user.click(screen.getByLabelText("Send message"));

      expect(onSend).toHaveBeenCalledWith("Hi there", undefined, profile, undefined);
    },
  );

  it("fills a gap row once the reader scrolls near it", async () => {
    const onFillHistoryGap = vi.fn(async () => {});
    render(
      <AgentSession
        agentType="session"
        blocks={GAP_BLOCKS}
        status="agent"
        onSend={vi.fn()}
        onStop={vi.fn()}
        historyGaps={GAPS}
        onFillHistoryGap={onFillHistoryGap}
      />,
    );

    stubViewport(getScroller(), 400);
    scrollTo(400);

    await waitFor(() =>
      expect(onFillHistoryGap).toHaveBeenCalledWith("g1", "older", {
        displayMode: { summaryMode: false, compactMode: true },
        shouldContinue: expect.any(Function),
      }),
    );
  });

  it("loads nothing when no history is missing", async () => {
    const onFillHistoryGap = vi.fn(async () => {});
    render(
      <AgentSession
        agentType="session"
        blocks={GAP_BLOCKS}
        status="agent"
        onSend={vi.fn()}
        onStop={vi.fn()}
        historyGaps={[]}
        onFillHistoryGap={onFillHistoryGap}
      />,
    );

    stubViewport(getScroller(), 400);
    scrollTo(400);
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    expect(onFillHistoryGap).not.toHaveBeenCalled();
    expect(screen.queryByText("Messages not loaded yet")).not.toBeInTheDocument();
  });

  it("shows the gap row loading while its fill is in flight", async () => {
    let resolveLoad: () => void = () => {};
    const onFillHistoryGap = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveLoad = resolve;
        }),
    );
    const props = {
      agentType: "session" as const,
      status: "agent" as const,
      onSend: vi.fn(),
      onStop: vi.fn(),
      onFillHistoryGap,
    };
    const { rerender } = render(<AgentSession {...props} blocks={GAP_BLOCKS} historyGaps={GAPS} />);

    stubViewport(getScroller(), 400);
    expect(screen.getByText("Messages not loaded yet")).toBeInTheDocument();
    scrollTo(400);
    expect(await screen.findByText("Loading messages…")).toBeInTheDocument();

    // The page closes the gap: its row goes with it.
    rerender(
      <AgentSession
        {...props}
        blocks={[GAP_BLOCKS[0], makeBlock("msg-200", "Middle"), GAP_BLOCKS[1]]}
        historyGaps={[]}
      />,
    );
    act(() => resolveLoad());
    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
    expect(onFillHistoryGap).toHaveBeenCalledTimes(1);
  });

  // A conversation whose history failed to load reads as empty, but is not a
  // new one: its composer must not offer (nor send with) first-prompt setup.
  it("does not treat a conversation whose history failed to load as a new one", () => {
    const session = createSessionEntry();
    session.persistedLoaded = true;
    session.historyLoadFailure = { message: "database is locked", retrying: false };
    useWsSessionStore.setState({ sessions: { "s-failed": session } });

    render(
      <AgentSession
        agentType="session"
        blocks={[]}
        status="idle"
        onSend={vi.fn()}
        onStop={vi.fn()}
        wsSessionId="s-failed"
      />,
    );

    expect(screen.getByRole("textbox").getAttribute("placeholder")).toMatch(/^Message the agent/);
    useWsSessionStore.setState({ sessions: {} });
  });

  it("says in the transcript why a gap failed to load and retries it", async () => {
    const onFillHistoryGap = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("database is locked"))
      // Still loading: done with its gap left open, it would load again once
      // the scroll rests.
      .mockReturnValue(new Promise(() => {}));
    render(
      <AgentSession
        agentType="session"
        blocks={GAP_BLOCKS}
        status="agent"
        onSend={vi.fn()}
        onStop={vi.fn()}
        historyGaps={GAPS}
        onFillHistoryGap={onFillHistoryGap}
      />,
    );

    stubViewport(getScroller(), 400);
    scrollTo(400);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load these messages");
    expect(alert).toHaveTextContent("database is locked");

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(onFillHistoryGap).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  // Conversation switch: the same `AgentSession` instance is reused when the
  // user navigates to a different session (the route only swaps params).
  // Its place in the previous conversation must not leak into the next one.
  it("opens the next conversation at its end when the conversation switches", () => {
    const baseProps = {
      agentType: "session" as const,
      status: "agent" as const,
      onSend: vi.fn(),
      onStop: vi.fn(),
    };
    const { rerender } = render(
      <AgentSession {...baseProps} wsSessionId="A" blocks={[makeBlock("a1", "First")]} />,
    );

    scrollTo(400);
    expect(getAutoScrollButton()).toHaveAttribute("aria-pressed", "false");

    rerender(<AgentSession {...baseProps} wsSessionId="B" blocks={[makeBlock("b1", "Second")]} />);

    expect(getAutoScrollButton()).toHaveAttribute("aria-pressed", "true");
    expect(getScroller().scrollTop).toBe(0);
  });

  it("runs one gap fill at a time however often the reader scrolls", async () => {
    let resolveLoad: () => void = () => {};
    const onFillHistoryGap = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveLoad = resolve;
        }),
    );

    render(
      <AgentSession
        agentType="session"
        blocks={GAP_BLOCKS}
        status="agent"
        onSend={vi.fn()}
        onStop={vi.fn()}
        historyGaps={GAPS}
        onFillHistoryGap={onFillHistoryGap}
      />,
    );

    stubViewport(getScroller(), 400);
    scrollTo(400);
    await waitFor(() => expect(onFillHistoryGap).toHaveBeenCalledTimes(1));
    scrollTo(420);
    scrollTo(440);
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    expect(onFillHistoryGap).toHaveBeenCalledTimes(1);

    act(() => resolveLoad());
  });
});
