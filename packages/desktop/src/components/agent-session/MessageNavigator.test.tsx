import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VirtuosoHandle } from "react-virtuoso";
import { toast } from "sonner";
import { act, fireEvent, render, screen, waitFor } from "@/test-utils";
import type { SessionPrompt } from "@/api/generated";
import type { MessageNavigatorDisplay } from "@/lib/agent-message-navigator";
import type { AgentBlockData } from "@/types/agent-block";
import type { DisplayItem } from "@/types/agent-stream";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { createSessionEntry } from "@/stores/ws-session-types";
import { AgentSessionProvider } from "./agent-session-context";
import { MessageNavigator } from "./MessageNavigator";

const promptsQuery = vi.hoisted(() => ({
  data: undefined as { prompts: SessionPrompt[] } | undefined,
  isFetching: false,
  calls: [] as Array<{ sessionDbId: number; enabled: boolean | undefined }>,
}));

vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useListSessionPrompts: (sessionDbId: number, options?: { query?: { enabled?: boolean } }) => {
    promptsQuery.calls.push({ sessionDbId, enabled: options?.query?.enabled });
    return {
      data: promptsQuery.data,
      isFetching: promptsQuery.isFetching,
      isError: false,
      error: null,
      refetch: vi.fn(),
    };
  },
}));

// Every jump a test starts, stopped after it so no rAF loop outlives it.
const jumpCancels: (() => void)[] = [];

afterEach(() => {
  for (const cancel of jumpCancels.splice(0)) cancel();
  promptsQuery.data = undefined;
  promptsQuery.isFetching = false;
  promptsQuery.calls.length = 0;
  useWsSessionStore.setState({ sessions: {} });
  vi.restoreAllMocks();
});

function item(id: string, content: string, messageDbId?: number): DisplayItem {
  const type: AgentBlockData["type"] = id.startsWith("msg-") ? "user_message" : "text";
  return { kind: "block", key: id, block: { id, type, content, messageDbId } };
}

const ITEMS: DisplayItem[] = [
  item("msg-1", "First question", 1),
  item("a1", "Answer one"),
  item("msg-2", "Second question about the login flow", 2),
  item("a2", "Answer two"),
  item("msg-3", "Third", 3),
];

/** A fake Virtuoso scroller whose item list mounts the given block ids. */
function makeScroller(mountedIds: string[], clientHeight = 0): HTMLElement {
  const scroller = document.createElement("div");
  const list = document.createElement("div");
  list.dataset.testid = "virtuoso-item-list";
  for (const id of mountedIds) {
    const row = document.createElement("div");
    const inner = document.createElement("div");
    inner.dataset.blockId = id;
    row.appendChild(inner);
    list.appendChild(row);
  }
  scroller.appendChild(list);
  scroller.scrollTo = vi.fn();
  Object.defineProperty(scroller, "clientHeight", { value: clientHeight });
  document.body.appendChild(scroller);
  return scroller;
}

const ALL_AIDS: MessageNavigatorDisplay = { rail: true, visibleRange: true, stickyPrompt: true };

interface SetupOptions {
  items?: DisplayItem[];
  mounted?: string[];
  clientHeight?: number;
  display?: MessageNavigatorDisplay;
}

function setup({
  items = ITEMS,
  mounted = ["msg-1", "a1", "msg-2", "a2", "msg-3"],
  clientHeight = 0,
  display = ALL_AIDS,
}: SetupOptions = {}) {
  const scrollerRef = { current: makeScroller(mounted, clientHeight) };
  const scrollToIndex = vi.fn();
  const virtuosoRef = createRef<VirtuosoHandle>() as { current: VirtuosoHandle | null };
  virtuosoRef.current = { scrollToIndex } as unknown as VirtuosoHandle;
  // Each turn load stays pending until the test settles it.
  const settleTurn = new Map<number, (found: boolean) => void>();
  const controls = {
    startJump: vi.fn((run: (settled: () => void) => () => void) => {
      const cancel = run(() => {});
      jumpCancels.push(cancel);
      return cancel;
    }),
    loadPromptTurn: vi.fn(
      (messageDbId: number) =>
        new Promise<boolean>((resolve) => settleTurn.set(messageDbId, resolve)),
    ),
    display,
  };
  const view = (nextItems: DisplayItem[]) => (
    <MessageNavigator
      items={nextItems}
      virtuosoRef={virtuosoRef}
      scrollerRef={scrollerRef}
      controls={controls}
      shortcutsEnabled
    />
  );
  const { rerender } = render(view(items));
  return {
    scroller: scrollerRef.current,
    scrollToIndex,
    controls,
    settleTurn: (messageDbId: number, found: boolean) =>
      act(async () => settleTurn.get(messageDbId)?.(found)),
    rerender: (next: DisplayItem[]) => rerender(view(next)),
  };
}

function mockRailRect(): HTMLElement {
  const rail = screen.getByTestId("message-navigator");
  rail.getBoundingClientRect = () => ({ top: 0, height: 300 }) as DOMRect;
  return rail;
}

function prompt(id: number, preview: string): SessionPrompt {
  return { id, preview, image_count: 0, attachment_count: 0 };
}

describe("MessageNavigator", () => {
  it("draws one tick per loaded prompt without a server list", () => {
    setup();
    expect(screen.getAllByTestId("message-navigator-tick")).toHaveLength(3);
  });

  it("draws every prompt of the session, loaded or not", () => {
    promptsQuery.data = { prompts: [prompt(0, "Older"), prompt(1, "First question")] };
    setup({ items: ITEMS.slice(0, 2) });
    expect(screen.getAllByTestId("message-navigator-tick")).toHaveLength(2);
  });

  it("renders nothing without user messages", () => {
    setup({ items: [item("a1", "Only the agent")] });
    expect(screen.queryByTestId("message-navigator")).not.toBeInTheDocument();
  });

  it("previews the message under the pointer", () => {
    setup();
    const rail = mockRailRect();
    fireEvent.pointerMove(rail, { clientY: 150, pointerType: "mouse" });
    const preview = screen.getByTestId("message-navigator-preview");
    expect(preview).toHaveTextContent("Second question about the login flow");
    expect(preview).toHaveTextContent("2/3");

    fireEvent.pointerLeave(rail);
    expect(screen.queryByTestId("message-navigator-preview")).not.toBeInTheDocument();
  });

  it("glides to a nearby message after handing it the viewport", () => {
    const { scroller, controls, scrollToIndex } = setup({ clientHeight: 800 });
    fireEvent.click(mockRailRect(), { clientY: 250, detail: 1 });
    expect(controls.startJump).toHaveBeenCalledTimes(1);
    expect(scroller.scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: "smooth" }));
    expect(scrollToIndex).not.toHaveBeenCalled();
  });

  it("brings an off-screen message in by index", () => {
    const { scrollToIndex } = setup({ mounted: ["a2", "msg-3"] });
    fireEvent.click(mockRailRect(), { clientY: 10, detail: 1 });
    expect(scrollToIndex).toHaveBeenCalledWith(
      expect.objectContaining({ index: 0, align: "start" }),
    );
  });

  it("activates a tick from the keyboard by its own index", () => {
    const { scrollToIndex } = setup({ mounted: ["msg-3"] });
    fireEvent.click(screen.getAllByTestId("message-navigator-tick")[1], { detail: 0 });
    expect(scrollToIndex).toHaveBeenCalledWith(expect.objectContaining({ index: 2 }));
  });

  it("loads an unloaded prompt's own turn, then jumps once its row exists", async () => {
    promptsQuery.data = { prompts: [prompt(0, "Older"), ...ITEMS.flatMap(toPrompt)] };
    const { controls, scrollToIndex, rerender, settleTurn } = setup({ mounted: [] });
    fireEvent.click(screen.getAllByTestId("message-navigator-tick")[0], { detail: 0 });
    expect(controls.loadPromptTurn).toHaveBeenCalledWith(0);
    expect(screen.getAllByTestId("message-navigator-tick")[0]).toHaveAttribute("aria-busy");

    // The turn lands: the store re-renders with the older prompt in it.
    await settleTurn(0, true);
    rerender([item("msg-0", "Older", 0), ...ITEMS]);
    expect(scrollToIndex).toHaveBeenCalledWith(expect.objectContaining({ index: 0 }));
    expect(screen.getAllByTestId("message-navigator-tick")[0]).not.toHaveAttribute("aria-busy");
  });

  it("reports a prompt that is no longer in the conversation", async () => {
    const toastError = vi.spyOn(toast, "error");
    promptsQuery.data = { prompts: [prompt(0, "Older"), ...ITEMS.flatMap(toPrompt)] };
    const { scrollToIndex, settleTurn } = setup({ mounted: [] });
    fireEvent.click(screen.getAllByTestId("message-navigator-tick")[0], { detail: 0 });
    await settleTurn(0, false);
    expect(toastError).toHaveBeenCalledWith("That message is no longer in the conversation.");
    expect(scrollToIndex).not.toHaveBeenCalled();
    expect(screen.getAllByTestId("message-navigator-tick")[0]).not.toHaveAttribute("aria-busy");
  });

  it("ignores a cancelled load settling after another prompt was picked", async () => {
    const toastError = vi.spyOn(toast, "error");
    promptsQuery.data = {
      prompts: [prompt(-1, "Oldest"), prompt(0, "Older"), ...ITEMS.flatMap(toPrompt)],
    };
    const { settleTurn } = setup({ mounted: [] });
    const tick = (index: number) => screen.getAllByTestId("message-navigator-tick")[index];
    fireEvent.click(tick(0), { detail: 0 });
    fireEvent.click(tick(0), { detail: 0 }); // Clicking it again cancels.
    expect(tick(0)).not.toHaveAttribute("aria-busy");
    fireEvent.click(tick(1), { detail: 0 });

    await settleTurn(-1, false);
    expect(toastError).not.toHaveBeenCalled();
    expect(tick(1)).toHaveAttribute("aria-busy");
  });

  it("jumps to the previous message with ⌥↑", () => {
    // jsdom rects are all zero, so the top probe resolves to the last mounted row (msg-3).
    const { scrollToIndex } = setup({ mounted: ["a2", "msg-3"] });
    fireEvent.keyDown(document, { key: "ArrowUp", code: "ArrowUp", altKey: true });
    expect(scrollToIndex).toHaveBeenCalledWith(expect.objectContaining({ index: 2 }));
  });

  it("bands the ticks of the turns on screen", async () => {
    // jsdom rects are all zero: the view's top and bottom both read the last mounted row (a2).
    setup({ mounted: ["a1", "msg-2", "a2"] });
    const band = await screen.findByTestId("message-navigator-range");
    expect(band.style.top).toBe(`${(1 / 3) * 100}%`);
    expect(band.style.height).toBe(`${(1 / 3) * 100}%`);
  });

  it("at the bottom, lights the last prompt even when its turn is short, and bands every turn on screen", async () => {
    // A 600px view resting on the bottom: a1 crosses the top probe, msg-3 (a
    // one-line last turn) ends just above the footer's gap.
    const { scroller } = setup({ mounted: ["a1", "msg-2", "a2", "msg-3"], clientHeight: 600 });
    const bottoms: Record<string, number> = { a1: 100, "msg-2": 200, a2: 520, "msg-3": 560 };
    for (const [id, bottom] of Object.entries(bottoms)) {
      const row = scroller.querySelector<HTMLElement>(`[data-block-id="${id}"]`)?.parentElement;
      if (!row) throw new Error(`${id} is not mounted`);
      row.getBoundingClientRect = () => ({ top: bottom - 40, bottom }) as DOMRect;
    }
    fireEvent.scroll(scroller);
    await waitFor(() =>
      expect(screen.getAllByTestId("message-navigator-tick")[2]).toHaveAttribute("aria-current"),
    );
    const band = screen.getByTestId("message-navigator-range");
    expect(band.style.top).toBe("0%");
    expect(band.style.height).toBe("100%");
    // The top turn's prompt (msg-1) has scrolled away: the sticky prompt recalls it.
    expect(screen.getByTestId("sticky-prompt")).toHaveTextContent("First question");
  });

  it("draws no band with the visible range off", async () => {
    setup({ mounted: ["a1", "msg-2", "a2"], display: { ...ALL_AIDS, visibleRange: false } });
    await waitFor(() =>
      expect(screen.getAllByTestId("message-navigator-tick")[1]).toHaveAttribute("aria-current"),
    );
    expect(screen.queryByTestId("message-navigator-range")).not.toBeInTheDocument();
  });

  it("recalls the prompt of the turn being read once it scrolled away, and goes back to it", async () => {
    // The top row is msg-2's reply; msg-2 itself is no longer mounted.
    const { scrollToIndex } = setup({ mounted: ["a2"] });
    const sticky = await screen.findByTestId("sticky-prompt");
    expect(sticky).toHaveTextContent("Second question about the login flow");
    fireEvent.click(screen.getByRole("button", { name: /Scroll to your message/ }));
    expect(scrollToIndex).toHaveBeenCalledWith(expect.objectContaining({ index: 2 }));
  });

  it("names the references of the prompt it recalls", async () => {
    const asked = item("msg-1", "/ping fix @src/lib/a.ts", 1);
    setup({ items: [asked, item("a1", "Done")], mounted: ["a1"] });
    const sticky = await screen.findByTestId("sticky-prompt");
    expect(sticky).toHaveTextContent("ping fix a.ts");
    expect(sticky.querySelectorAll(".prompt-reference")).toHaveLength(2);
    const button = screen.getByRole("button", { name: "Scroll to your message: /ping fix a.ts" });
    expect(button).toHaveAttribute("title", "/ping fix a.ts");
    // A token inside this button is never a button itself.
    expect(button.querySelector("button, a")).toBeNull();
  });

  it("labels a tick with whole references, by name", () => {
    const text = `${"word ".repeat(13)}then @src/lib/a.ts and @src/components/LongFileName.tsx`;
    setup({ items: [item("msg-1", text, 1), item("msg-2", "Second", 2)] });
    expect(
      screen.getByRole("button", {
        name: `Jump to message 1 of 2: ${"word ".repeat(13)}then a.ts and…`,
      }),
    ).toBeInTheDocument();
  });

  it("previews references as tokens", () => {
    setup({ items: [item("msg-1", "fix @src/lib/a.ts", 1), item("msg-2", "Second", 2)] });
    const rail = mockRailRect();
    fireEvent.pointerMove(rail, { clientY: 110 });
    const preview = screen.getByTestId("message-navigator-preview");
    expect(preview).toHaveTextContent("fix a.ts");
    expect(preview).not.toHaveTextContent("src/lib");
  });

  it("recalls nothing while the prompt is still on screen", async () => {
    const { scroller } = setup({ mounted: ["msg-2", "a2"] });
    const promptRow = scroller.querySelector<HTMLElement>('[data-block-id="msg-2"]')?.parentElement;
    if (!promptRow) throw new Error("msg-2 is not mounted");
    // Its row still reaches below the line a jump parks a prompt under.
    promptRow.getBoundingClientRect = () => ({ top: 24, bottom: 80 }) as DOMRect;
    await waitFor(() =>
      expect(screen.getAllByTestId("message-navigator-tick")[1]).toHaveAttribute("aria-current"),
    );
    expect(screen.queryByTestId("sticky-prompt")).not.toBeInTheDocument();
  });

  it("keeps the sticky prompt without the rail, and leaves ⌥↑ / ⌥↓ alone", async () => {
    const { scrollToIndex } = setup({
      mounted: ["a2"],
      display: { rail: false, visibleRange: true, stickyPrompt: true },
    });
    expect(await screen.findByTestId("sticky-prompt")).toBeInTheDocument();
    expect(screen.queryByTestId("message-navigator")).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: "ArrowUp", code: "ArrowUp", altKey: true });
    expect(scrollToIndex).not.toHaveBeenCalled();
  });

  it("scrolls the transcript with a wheel turned over the rail, and nothing behind it", () => {
    const { scroller } = setup();
    const heard = vi.fn();
    scroller.addEventListener("wheel", heard);
    const wheel = new WheelEvent("wheel", { deltaY: 90, bubbles: true, cancelable: true });
    screen.getByTestId("message-navigator").dispatchEvent(wheel);
    expect(scroller.scrollTop).toBe(90);
    // The transcript hears it (so reading upward leaves the bottom), and the
    // page or a grid around the card does not scroll too.
    expect(heard).toHaveBeenCalledWith(expect.objectContaining({ deltaY: 90 }));
    expect(wheel.defaultPrevented).toBe(true);
  });

  it("defers the /prompts query until the user interacts with the rail", () => {
    useWsSessionStore.setState({
      sessions: {
        "ws-feature-1": {
          ...createSessionEntry(),
          sessionDbId: 4236,
          historyGaps: [{ id: "gap-1", afterId: null, beforeId: 100 }],
        },
      },
    });
    const scrollerRef = { current: makeScroller(["msg-1", "a1", "msg-2", "a2", "msg-3"], 0) };
    const virtuosoRef = createRef<VirtuosoHandle>() as { current: VirtuosoHandle | null };
    virtuosoRef.current = { scrollToIndex: vi.fn() } as unknown as VirtuosoHandle;
    const controls = {
      startJump: vi.fn(() => () => {}),
      loadPromptTurn: vi.fn(() => Promise.resolve(true)),
      display: ALL_AIDS,
    };
    render(
      <AgentSessionProvider
        value={{
          wsSessionId: "ws-feature-1",
          featureId: 1,
          sendPrompt: vi.fn(),
          openModelPicker: vi.fn(),
        }}
      >
        <MessageNavigator
          items={ITEMS}
          virtuosoRef={virtuosoRef}
          scrollerRef={scrollerRef}
          controls={controls}
          shortcutsEnabled
        />
      </AgentSessionProvider>,
    );

    expect(promptsQuery.calls.at(-1)).toEqual({ sessionDbId: 4236, enabled: false });

    promptsQuery.isFetching = true;
    fireEvent.pointerEnter(screen.getByTestId("message-navigator"));
    expect(promptsQuery.calls.at(-1)).toEqual({ sessionDbId: 4236, enabled: true });
    expect(screen.getByTestId("message-navigator")).toHaveAttribute("aria-busy", "true");
  });
});

function toPrompt(displayItem: DisplayItem): SessionPrompt[] {
  if (displayItem.kind !== "block" || displayItem.block.messageDbId === undefined) return [];
  return [prompt(displayItem.block.messageDbId, displayItem.block.content)];
}
