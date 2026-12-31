import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "@/lib/toast";
import type { SubagentRun } from "@/api/generated";
import { TranscriptScroll } from "@/components/transcript-list/transcript-scroll";
import { SubagentCards } from "@/components/agent-session/subagent-cards";
import { SubagentLinkContext } from "@/components/agent-session/subagent-reveal";
import { act, render, screen, within } from "@/test-utils";
import { ComposerContextProvider, type ComposerContextValue } from "./ComposerContext";
import { ComposerStack, StackSection } from "./ComposerStack";
import { RunningAgents } from "./RunningAgents";
import { LIST_AFTER_MS } from "./useSettledOffScreen";

const runs: { current: SubagentRun[] } = { current: [] };
const mobile = { current: false };
vi.mock("@/hooks/useFeatureSubagents", () => ({
  useRunningSubagents: () => runs.current,
}));
vi.mock("@/hooks/useIsMobile", () => ({
  useIsMobile: () => mobile.current,
}));
const inHome = vi.hoisted(() => ({ current: new Set<string>() }));
vi.mock("@/components/home/home-beside", () => ({ useHomeBeside: () => inHome.current }));
vi.mock("@/lib/toast", () => ({ toast: { info: vi.fn() } }));

function run(overrides: Partial<SubagentRun>): SubagentRun {
  return {
    toolUseId: "toolu_1",
    sessionId: 9,
    status: "running",
    background: false,
    modelResolved: true,
    startedAt: "2026-10-31T10:00:00Z",
    ...overrides,
  };
}

/** Reports a card on screen as soon as it is observed, as a scroller would. */
class ShowingObserver {
  constructor(private readonly callback: IntersectionObserverCallback) {}
  root = null;
  observe = (target: Element): void => {
    this.callback(
      [{ target, isIntersecting: true } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  };
  unobserve = (): void => {};
  disconnect = (): void => {};
}

/** The list over a transcript whose revealer answers `reveal`. */
function renderList(reveal: (toolUseId: string) => boolean) {
  const cards = new SubagentCards();
  const scroller = document.createElement("div");
  cards.attach({ reveal, getScroller: () => scroller });
  const composer = { featureId: 1, sessionId: 9 } as unknown as ComposerContextValue;
  const view = render(
    <SubagentLinkContext.Provider value={{ cards, transcript: new TranscriptScroll() }}>
      <ComposerContextProvider value={composer}>
        <RunningAgents />
      </ComposerContextProvider>
    </SubagentLinkContext.Provider>,
  );
  // An agent out of view joins the list once it has stayed out for a moment.
  settle();
  /** A card scrolled into view. Returns its unmount (the card leaving). */
  const showCard = (toolUseId: string): (() => void) => {
    let untrack = (): void => {};
    act(() => {
      untrack = cards.track(document.createElement("section"), toolUseId);
    });
    return () => act(untrack);
  };
  return { ...view, showCard };
}

function settle(ms: number = LIST_AFTER_MS): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe("RunningAgents", () => {
  beforeEach(() => {
    mobile.current = false;
    inHome.current = new Set();
    vi.stubGlobal("IntersectionObserver", ShowingObserver);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-10-31T10:05:30Z"));
    vi.mocked(toast.info).mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("is absent while no sub-agent runs", () => {
    runs.current = [];
    renderList(vi.fn(() => true));
    expect(screen.queryByRole("region", { name: "Running agents" })).not.toBeInTheDocument();
  });

  it("leaves them to Home while it lists them right beside", () => {
    runs.current = [run({ toolUseId: "a", agentType: "Explore" })];
    inHome.current = new Set(["agents"]);
    renderList(vi.fn(() => true));
    expect(screen.queryByRole("region", { name: "Running agents" })).not.toBeInTheDocument();
  });

  it("lists each running sub-agent with its task, and flags background ones", () => {
    runs.current = [
      run({ toolUseId: "a", agentType: "Explore", description: "Map the router" }),
      run({
        toolUseId: "b",
        agentName: "reviewer",
        description: "Review the diff",
        background: true,
      }),
    ];
    renderList(vi.fn(() => true));
    const section = screen.getByRole("region", { name: "Running agents" });
    expect(section).toHaveTextContent("Running agents · 2");
    expect(
      screen.getByRole("button", { name: "Show Explore: Map the router in the conversation" }),
    ).toHaveTextContent("Map the router");
    expect(
      screen.getByRole("button", { name: "Show reviewer: Review the diff in the conversation" }),
    ).toHaveTextContent("background");
  });

  it("scrolls the transcript to the agent's card on click, and says so when it is not loaded", async () => {
    runs.current = [run({ toolUseId: "toolu_far", agentType: "Explore" })];
    const reveal = vi.fn(() => false);
    const { user } = renderList(reveal);
    await user.click(screen.getByRole("button", { name: "Show Explore in the conversation" }));
    expect(reveal).toHaveBeenCalledWith("toolu_far");
    expect(toast.info).toHaveBeenCalledWith(
      "That agent's card is not in the loaded conversation yet.",
    );
  });

  it("asks the transcript for the agent's card, quietly when it is there", async () => {
    runs.current = [run({ toolUseId: "toolu_near", agentType: "Explore" })];
    const reveal = vi.fn(() => true);
    const { user } = renderList(reveal);
    await user.click(screen.getByRole("button", { name: "Show Explore in the conversation" }));
    expect(reveal).toHaveBeenCalledWith("toolu_near");
    expect(toast.info).not.toHaveBeenCalled();
  });

  it("leaves out an agent whose card shows in the conversation, and goes when all do", () => {
    runs.current = [
      run({ toolUseId: "near", agentType: "Explore", description: "Map the router" }),
      run({ toolUseId: "far", agentType: "Plan", description: "Draft the steps" }),
    ];
    const { showCard } = renderList(vi.fn(() => true));
    showCard("near");
    expect(screen.getByRole("region", { name: "Running agents" })).toHaveTextContent(
      "Running agents · 1",
    );
    expect(screen.queryByRole("button", { name: /Map the router/ })).not.toBeInTheDocument();
    showCard("far");
    expect(screen.queryByRole("region", { name: "Running agents" })).not.toBeInTheDocument();
  });

  it("does not list an agent whose card dips out of view for less than the delay", () => {
    runs.current = [run({ toolUseId: "a", agentType: "Explore", description: "Map the router" })];
    const { showCard } = renderList(vi.fn(() => true));
    const hide = showCard("a");
    expect(screen.queryByRole("region", { name: "Running agents" })).not.toBeInTheDocument();
    // A card dipping out for a frame (a glide, a remount) moves nothing.
    hide();
    settle(LIST_AFTER_MS - 1);
    expect(screen.queryByRole("region", { name: "Running agents" })).not.toBeInTheDocument();
    showCard("a");
    settle();
    expect(screen.queryByRole("region", { name: "Running agents" })).not.toBeInTheDocument();
  });

  it("lists an agent whose card stays out of view after the delay", () => {
    runs.current = [run({ toolUseId: "a", agentType: "Explore", description: "Map the router" })];
    const { showCard } = renderList(vi.fn(() => true));
    const hide = showCard("a");
    hide();
    settle(LIST_AFTER_MS - 1);
    expect(screen.queryByRole("region", { name: "Running agents" })).not.toBeInTheDocument();
    settle(1);
    expect(screen.getByRole("region", { name: "Running agents" })).toHaveTextContent(
      "Running agents · 1",
    );
    showCard("a");
    expect(screen.queryByRole("region", { name: "Running agents" })).not.toBeInTheDocument();
  });

  it("keeps a listed agent while another agent's card comes and goes", () => {
    runs.current = [
      run({ toolUseId: "far", agentType: "Plan", description: "Draft the steps" }),
      run({ toolUseId: "near", agentType: "Explore", description: "Map the router" }),
    ];
    const { showCard } = renderList(vi.fn(() => true));
    const hideNear = showCard("near");
    expect(screen.getByRole("region", { name: "Running agents" })).toHaveTextContent(
      "Running agents · 1",
    );
    hideNear();
    settle(LIST_AFTER_MS / 2);
    expect(screen.getByRole("button", { name: /Draft the steps/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Map the router/ })).not.toBeInTheDocument();
    settle(LIST_AFTER_MS / 2);
    expect(screen.getByRole("region", { name: "Running agents" })).toHaveTextContent(
      "Running agents · 2",
    );
  });

  it("shows up to 3 individual rows on desktop without an overflow row", () => {
    runs.current = [
      run({ toolUseId: "a", agentType: "general-purpose", description: "Lot A" }),
      run({ toolUseId: "b", agentType: "general-purpose", description: "Lot B" }),
      run({ toolUseId: "c", agentType: "general-purpose", description: "Lot C" }),
    ];
    renderList(vi.fn(() => true));
    const section = screen.getByRole("region", { name: "Running agents" });
    expect(within(section).getAllByRole("listitem")).toHaveLength(3);
    expect(screen.queryByRole("button", { name: /other running agent/ })).not.toBeInTheDocument();
  });

  it("caps desktop at 3 rows from 4 agents on and opens a named popover for the rest", async () => {
    runs.current = [
      run({
        toolUseId: "a",
        agentType: "general-purpose",
        description: "Lot A",
        background: true,
        model: "claude-opus-5-5",
        startedAt: "2026-10-31T10:00:05Z",
      }),
      run({
        toolUseId: "b",
        agentType: "general-purpose",
        description: "Lot B",
        background: true,
        model: "claude-opus-5-5",
        startedAt: "2026-10-31T10:00:28Z",
      }),
      run({
        toolUseId: "c",
        agentType: "general-purpose",
        description: "Lot C",
        background: true,
        model: "claude-opus-5-5",
        startedAt: "2026-10-31T10:00:52Z",
      }),
      run({
        toolUseId: "d",
        agentType: "general-purpose",
        description: "Lot D",
        background: true,
        model: "claude-opus-5-5",
        startedAt: "2026-10-31T10:02:30Z",
      }),
      run({
        toolUseId: "e",
        agentType: "general-purpose",
        description: "Lot E",
        background: true,
        model: "claude-opus-5-5",
        startedAt: "2026-10-31T10:04:17Z",
      }),
    ];
    const reveal = vi.fn(() => true);
    const { user } = renderList(reveal);

    const section = screen.getByRole("region", { name: "Running agents" });
    expect(section).toHaveTextContent("Running agents · 5");
    expect(within(section).getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByRole("button", { name: /Lot A/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Lot B/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Lot C/ })).not.toBeInTheDocument();

    const overflowButton = screen.getByRole("button", { name: "Show 3 other running agents" });
    expect(overflowButton).toHaveTextContent("+3 more");
    expect(overflowButton).toHaveTextContent("Lot C · Lot D · Lot E");
    expect(overflowButton).toHaveTextContent("background");
    expect(overflowButton).toHaveTextContent("claude-opus-5-5");
    expect(overflowButton).toHaveTextContent("1:13–4:38");

    await user.click(overflowButton);
    const popover = screen.getByRole("dialog", { name: "3 other running agents" });
    expect(within(popover).getAllByRole("listitem")).toHaveLength(3);
    expect(within(popover).queryByRole("button", { name: /Lot A/ })).not.toBeInTheDocument();
    expect(within(popover).getByRole("button", { name: /Lot C/ })).toBeInTheDocument();
    expect(within(popover).getByRole("button", { name: /Lot E/ })).toBeInTheDocument();

    await user.click(
      within(popover).getByRole("button", {
        name: "Show general-purpose: Lot D in the conversation",
      }),
    );
    expect(reveal).toHaveBeenCalledWith("d");
    expect(
      screen.queryByRole("dialog", { name: "3 other running agents" }),
    ).not.toBeInTheDocument();
  });

  it("summarizes partial background count, multiple models, requested model, and identical start times", () => {
    runs.current = [
      run({ toolUseId: "a", description: "One" }),
      run({ toolUseId: "b", description: "Two" }),
      run({
        toolUseId: "c",
        description: "Three",
        background: true,
        model: "claude-opus-5-5",
        startedAt: "2026-10-31T10:04:25Z",
      }),
      run({
        toolUseId: "d",
        description: "Four",
        background: false,
        model: "claude-sonnet-5-5",
        startedAt: "2026-10-31T10:04:25Z",
      }),
      run({
        toolUseId: "e",
        description: "Five",
        background: true,
        model: "claude-opus-5-5",
        startedAt: "2026-10-31T10:04:25Z",
      }),
    ];
    renderList(vi.fn(() => true));

    const overflowButton = screen.getByRole("button", { name: "Show 3 other running agents" });
    expect(overflowButton).toHaveTextContent("2 background");
    expect(overflowButton).toHaveTextContent("2 models");
    expect(overflowButton).toHaveTextContent("1:05");
    expect(overflowButton).not.toHaveTextContent("1:05–1:05");
  });

  it("marks unresolved single-model overflow with Requested model tooltip and toasts unloaded cards", async () => {
    runs.current = [
      run({ toolUseId: "a", description: "One" }),
      run({ toolUseId: "b", description: "Two" }),
      run({ toolUseId: "c", description: "Three", model: "opus", modelResolved: false }),
      run({ toolUseId: "d", description: "Four", model: "opus", modelResolved: false }),
    ];
    const reveal = vi.fn(() => false);
    const { user } = renderList(reveal);

    const overflowButton = screen.getByRole("button", { name: "Show 2 other running agents" });
    expect(overflowButton).toHaveTextContent("+2 more");
    expect(within(overflowButton).getByTitle("Requested model opus")).toBeInTheDocument();

    await user.click(overflowButton);
    await user.click(screen.getByRole("button", { name: /Three/ }));
    expect(reveal).toHaveBeenCalledWith("c");
    expect(toast.info).toHaveBeenCalledWith(
      "That agent's card is not in the loaded conversation yet.",
    );
    expect(
      screen.queryByRole("dialog", { name: "2 other running agents" }),
    ).not.toBeInTheDocument();
  });

  it("shows a single agent row directly on mobile when only 1 agent runs", () => {
    mobile.current = true;
    runs.current = [run({ toolUseId: "a", agentType: "Explore", description: "Map the router" })];
    renderList(vi.fn(() => true));

    const section = screen.getByRole("region", { name: "Running agents" });
    expect(within(section).getAllByRole("listitem")).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "Show Explore: Map the router in the conversation" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Show 1 running agent/ })).not.toBeInTheDocument();
  });

  it("caps mobile at 1 summary row from 2 agents on, omits desktop click hint, and opens a sheet with all agents", async () => {
    mobile.current = true;
    runs.current = [
      run({
        toolUseId: "a",
        agentType: "general-purpose",
        description: "Lot A",
        background: true,
        model: "claude-opus-5-5",
        startedAt: "2026-10-31T10:00:05Z",
      }),
      run({
        toolUseId: "b",
        agentType: "general-purpose",
        description: "Lot B",
        background: false,
        model: "claude-sonnet-5-5",
        startedAt: "2026-10-31T10:03:30Z",
      }),
      run({
        toolUseId: "c",
        agentType: "general-purpose",
        description: "Lot C",
        background: true,
        model: "claude-opus-5-5",
        startedAt: "2026-10-31T10:04:17Z",
      }),
    ];
    const reveal = vi.fn(() => true);
    const { user } = renderList(reveal);

    const section = screen.getByRole("region", { name: "Running agents" });
    expect(section).toHaveTextContent("Running agents · 3");
    expect(section).not.toHaveTextContent("Click one to find it in the conversation");
    expect(within(section).getAllByRole("listitem")).toHaveLength(1);

    const summaryButton = screen.getByRole("button", { name: "Show 3 running agents" });
    expect(summaryButton).toHaveTextContent("3 agents");
    expect(summaryButton).toHaveTextContent("Lot A · Lot B · Lot C");
    expect(summaryButton).toHaveTextContent("2 background");
    expect(summaryButton).toHaveTextContent("1:13–5:25");

    await user.click(summaryButton);
    const dialog = screen.getByRole("dialog", { name: "Running agents · 3" });
    expect(dialog).toHaveTextContent("Tap one to find it in the conversation");
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(3);
    expect(within(dialog).getByRole("button", { name: /Lot A/ })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /Lot B/ })).toBeInTheDocument();

    await user.click(
      within(dialog).getByRole("button", {
        name: "Show general-purpose: Lot C in the conversation",
      }),
    );
    expect(reveal).toHaveBeenCalledWith("c");
    expect(screen.queryByRole("dialog", { name: "Running agents · 3" })).not.toBeInTheDocument();
  });

  it("keeps the overflow popover open and clickable when ComposerStack starts folding", async () => {
    runs.current = [
      run({ toolUseId: "a", description: "Lot A" }),
      run({ toolUseId: "b", description: "Lot B" }),
      run({ toolUseId: "c", description: "Lot C" }),
      run({ toolUseId: "d", description: "Lot D" }),
    ];
    const reveal = vi.fn(() => true);
    const cards = new SubagentCards();
    const scroller = document.createElement("div");
    cards.attach({ reveal, getScroller: () => scroller });
    const composer = { featureId: 1, sessionId: 9 } as unknown as ComposerContextValue;

    function Stack({ crowded }: { crowded: boolean }) {
      return (
        <SubagentLinkContext.Provider value={{ cards, transcript: new TranscriptScroll() }}>
          <ComposerContextProvider value={composer}>
            <ComposerStack>
              <RunningAgents />
              <StackSection tone="schedule" label="Scheduled" title="Scheduled" summary="Soon">
                <p>Scheduled body</p>
              </StackSection>
              {crowded && (
                <StackSection tone="queue" label="Queued" title="Queued" summary="Next">
                  <p>Queued body</p>
                </StackSection>
              )}
            </ComposerStack>
          </ComposerContextProvider>
        </SubagentLinkContext.Provider>
      );
    }

    const { user, rerender } = render(<Stack crowded={false} />);
    settle();
    await user.click(screen.getByRole("button", { name: "Show 2 other running agents" }));
    expect(screen.getByRole("dialog", { name: "2 other running agents" })).toBeInTheDocument();

    // A 3rd section arrives and folds the stack; RunningAgents stays pinned while the popover is open.
    rerender(<Stack crowded />);
    const popover = screen.getByRole("dialog", { name: "2 other running agents" });
    await user.click(within(popover).getByRole("button", { name: /Lot D/ }));
    expect(reveal).toHaveBeenCalledWith("d");
    expect(
      screen.queryByRole("dialog", { name: "2 other running agents" }),
    ).not.toBeInTheDocument();
  });
});
