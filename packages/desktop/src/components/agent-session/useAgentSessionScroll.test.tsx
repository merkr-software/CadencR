import { renderHook, waitFor, act } from "@/test-utils";
import type { VirtuosoHandle } from "react-virtuoso";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { useAgentSessionScroll } from "./useAgentSessionScroll";
import { popResize, pushResize } from "@/lib/resize-coordinator";
import type { AgentBlockData } from "@/types/agent-block";
import type { HistoryGap } from "@/types/agent-stream";

const isIosMock = vi.fn(() => false);
vi.mock("@/lib/is-ios", () => ({ isIos: () => isIosMock() }));

function makeBlock(id: string): AgentBlockData {
  return { id, type: "text", content: `block ${id}` };
}

function stubGeometry(el: HTMLElement, scrollHeight: number, clientHeight: number): void {
  Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => scrollHeight });
  Object.defineProperty(el, "clientHeight", { configurable: true, get: () => clientHeight });
  el.getBoundingClientRect = () =>
    ({
      left: 0,
      right: 100,
      top: 0,
      bottom: 500,
      width: 100,
      height: 500,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
}

function dispatchScroll(el: HTMLElement, scrollTop: number): void {
  el.scrollTop = scrollTop;
  act(() => {
    el.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
}

async function waitForAnimationFrame(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
}

function rect(top: number, height: number): DOMRect {
  return {
    left: 0,
    right: 100,
    top,
    bottom: top + height,
    width: 100,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function stubRow(row: HTMLElement, index: number, top: number, height: number): void {
  row.setAttribute("data-item-index", String(index));
  row.getBoundingClientRect = () => rect(top, height);
}

/**
 * Virtuoso's item list holding the reader's row (on screen, at the top of the
 * 0–500 viewport) and one gap row at `top`, in layout order.
 */
function mountGapRow(
  scroller: HTMLElement,
  { top, hasAbove }: { top: number; hasAbove: boolean },
): HTMLElement {
  const list = document.createElement("div");
  list.setAttribute("data-testid", "virtuoso-item-list");
  const reader = document.createElement("div");
  stubRow(reader, 1001, 0, 200);
  reader.appendChild(document.createElement("div")).setAttribute("data-block-id", "msg-600");
  const row = document.createElement("div");
  stubRow(row, top < 0 ? 1000 : 1002, top, 24);
  const gap = row.appendChild(document.createElement("div"));
  gap.setAttribute("data-history-gap-id", "g1");
  if (hasAbove) gap.setAttribute("data-history-gap-has-above", "");
  gap.getBoundingClientRect = () => rect(top, 24);
  list.append(...(top < 0 ? [row, reader] : [reader, row]));
  scroller.appendChild(list);
  return gap;
}

const GAPS: HistoryGap[] = [{ id: "g1", afterId: 10, beforeId: 500 }];
const SHRUNK_GAPS: HistoryGap[] = [{ id: "g1", afterId: 10, beforeId: 400 }];

type FillGap = (gapId: string, direction: "older" | "newer") => Promise<void>;

/** The reader's own input: the wheel the scroll comes from. */
function wheelUp(scroller: HTMLElement): void {
  act(() => {
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
  });
}

function renderGapScroll(
  onFillGap: FillGap,
  gapRow: { top: number; hasAbove: boolean } = { top: -300, hasAbove: true },
  { engaged = true }: { engaged?: boolean } = {},
) {
  const hook = renderHook(
    ({
      conversationKey,
      historyGaps = GAPS,
    }: {
      conversationKey: string;
      historyGaps?: HistoryGap[];
    }) =>
      useAgentSessionScroll({
        blocks: [makeBlock("1"), makeBlock("2")],
        conversationKey,
        liveOutput: false,
        historyGaps,
        onFillGap,
      }),
    {
      initialProps: { conversationKey: "conversation-a" } as {
        conversationKey: string;
        historyGaps?: HistoryGap[];
      },
    },
  );
  const scroller = document.createElement("div");
  stubGeometry(scroller, 2_000, 500);
  const gap = mountGapRow(scroller, gapRow);
  act(() => hook.result.current.scrollContainerRef(scroller));
  // HistoryGapRow registers itself as it mounts.
  act(() => {
    hook.result.current.historyGapStatus.trackRow(gap);
  });
  if (engaged) wheelUp(scroller);
  onTestFinished(() => act(() => hook.result.current.scrollContainerRef(null)));
  return { ...hook, scroller };
}

afterEach(() => {
  isIosMock.mockReturnValue(false);
});

describe("useAgentSessionScroll history gaps", () => {
  it("fills a mounted gap row above the reader from the reader's side", async () => {
    const onFillGap = vi.fn(async () => {});
    const { scroller } = renderGapScroll(onFillGap);

    dispatchScroll(scroller, 900);

    await waitFor(() =>
      expect(onFillGap).toHaveBeenCalledWith("g1", "older", expect.any(Function)),
    );
  });

  it("fills a gap row below the reader downward from the rows above it", async () => {
    const onFillGap = vi.fn(async () => {});
    const { scroller } = renderGapScroll(onFillGap, { top: 420, hasAbove: true });

    dispatchScroll(scroller, 900);

    await waitFor(() =>
      expect(onFillGap).toHaveBeenCalledWith("g1", "newer", expect.any(Function)),
    );
  });

  it("fills a gap with nothing loaded above it upward, wherever it sits", async () => {
    const onFillGap = vi.fn(async () => {});
    const { scroller } = renderGapScroll(onFillGap, { top: 420, hasAbove: false });

    dispatchScroll(scroller, 900);

    await waitFor(() =>
      expect(onFillGap).toHaveBeenCalledWith("g1", "older", expect.any(Function)),
    );
  });

  it("runs one fill at a time, and keeps filling while the gap row stays mounted", async () => {
    let resolveFill: () => void = () => {};
    const onFillGap = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveFill = resolve;
        }),
    );
    const { result, rerender, scroller } = renderGapScroll(onFillGap);

    dispatchScroll(scroller, 900);
    await waitFor(() => expect(onFillGap).toHaveBeenCalledTimes(1));
    expect(result.current.historyGapStatus.fillingGapId).toBe("g1");
    dispatchScroll(scroller, 800);
    await waitForAnimationFrame();
    expect(onFillGap).toHaveBeenCalledTimes(1);

    // The page shrinks the gap; its row is still mounted, so the next one loads.
    rerender({ conversationKey: "conversation-a", historyGaps: SHRUNK_GAPS });
    act(() => resolveFill());
    await waitFor(() => expect(onFillGap).toHaveBeenCalledTimes(2));
  });

  it("does not refill a gap that a fill left unchanged", async () => {
    const onFillGap = vi.fn(async () => {});
    const { scroller } = renderGapScroll(onFillGap);

    dispatchScroll(scroller, 900);
    await waitFor(() => expect(onFillGap).toHaveBeenCalledTimes(1));
    await waitForAnimationFrame();
    await waitForAnimationFrame();
    expect(onFillGap).toHaveBeenCalledTimes(1);
  });

  it("stands down while a jump settles, and fills once it has", async () => {
    const onFillGap = vi.fn(async () => {});
    const { result, scroller } = renderGapScroll(onFillGap);
    let settled: () => void = () => {};

    act(() => {
      result.current.startJump((done) => {
        settled = done;
        return () => {};
      });
    });
    dispatchScroll(scroller, 900);
    await waitForAnimationFrame();
    expect(onFillGap).not.toHaveBeenCalled();

    act(() => settled());
    await waitFor(() =>
      expect(onFillGap).toHaveBeenCalledWith("g1", "older", expect.any(Function)),
    );
  });

  it("keeps a newer jump's hold when an older jump it replaced settles", async () => {
    const onFillGap = vi.fn(async () => {});
    const { result, scroller } = renderGapScroll(onFillGap);
    const releases: Array<() => void> = [];
    const start = (): void => {
      act(() => {
        result.current.startJump((done) => {
          releases.push(done);
          return done;
        });
      });
    };

    start();
    start();
    dispatchScroll(scroller, 900);
    await waitForAnimationFrame();
    expect(onFillGap).not.toHaveBeenCalled();

    act(() => releases[1]());
    await waitFor(() => expect(onFillGap).toHaveBeenCalledTimes(1));
  });

  it("stands down while a jump holds the view, until the reader's next input", async () => {
    const onFillGap = vi.fn(async () => {});
    const { result, scroller } = renderGapScroll(onFillGap);

    act(() => {
      result.current.startJump(() => () => {});
    });
    dispatchScroll(scroller, 900);
    await waitForAnimationFrame();
    expect(onFillGap).not.toHaveBeenCalled();

    act(() => {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
    });
    await waitFor(() =>
      expect(onFillGap).toHaveBeenCalledWith("g1", "older", expect.any(Function)),
    );
  });

  it("stops after a failed fill until the reader retries", async () => {
    const onFillGap = vi.fn(async () => {
      throw new Error("Service unavailable");
    });
    const { result, scroller } = renderGapScroll(onFillGap);

    dispatchScroll(scroller, 900);
    await waitFor(() =>
      expect(result.current.historyGapStatus.failures.get("g1")).toBe("Service unavailable"),
    );
    dispatchScroll(scroller, 800);
    await waitForAnimationFrame();
    expect(onFillGap).toHaveBeenCalledTimes(1);

    act(() => result.current.historyGapStatus.retry());
    await waitFor(() => expect(onFillGap).toHaveBeenCalledTimes(2));
  });

  it("tries each gap once while the service fails, instead of alternating between them", async () => {
    const onFillGap = vi.fn(async () => {
      throw new Error("Service unavailable");
    });
    const { result, rerender, scroller } = renderGapScroll(onFillGap);
    const second = scroller
      .querySelector("[data-testid=virtuoso-item-list]")!
      .appendChild(document.createElement("div"));
    second.setAttribute("data-item-index", "1003");
    const gap = second.appendChild(document.createElement("div"));
    gap.setAttribute("data-history-gap-id", "g2");
    gap.getBoundingClientRect = () => rect(450, 24);
    second.getBoundingClientRect = () => rect(450, 24);
    rerender({
      conversationKey: "conversation-a",
      historyGaps: [...GAPS, { id: "g2", afterId: 600, beforeId: 700 }],
    });
    act(() => {
      result.current.historyGapStatus.trackRow(gap);
    });

    await waitFor(() => expect(result.current.historyGapStatus.failures.size).toBe(2));
    for (let frame = 0; frame < 5; frame += 1) await waitForAnimationFrame();
    expect(onFillGap).toHaveBeenCalledTimes(2);
  });

  it("forgets a failure once another load closed its gap", async () => {
    const onFillGap = vi.fn(async () => {
      throw new Error("Service unavailable");
    });
    const { result, rerender, scroller } = renderGapScroll(onFillGap);

    dispatchScroll(scroller, 900);
    await waitFor(() => expect(result.current.historyGapStatus.failures.has("g1")).toBe(true));

    rerender({ conversationKey: "conversation-a", historyGaps: [] });
    expect(result.current.historyGapStatus.failures.size).toBe(0);
  });

  it("drops a fill still in flight when the conversation changes", async () => {
    const onFillGap = vi.fn(
      () =>
        new Promise<void>(() => {
          // Intentionally unresolved until after the conversation switch.
        }),
    );
    const { result, rerender, scroller } = renderGapScroll(onFillGap);

    dispatchScroll(scroller, 900);
    await waitFor(() => expect(result.current.historyGapStatus.fillingGapId).toBe("g1"));

    rerender({ conversationKey: "conversation-b" });
    expect(result.current.historyGapStatus.fillingGapId).toBeNull();
  });

  it("does not prefetch a gap off screen before the reader scrolls or jumps", async () => {
    const onFillGap = vi.fn(async () => {});
    const { scroller } = renderGapScroll(onFillGap, undefined, { engaged: false });

    dispatchScroll(scroller, 900);
    await waitForAnimationFrame();
    await waitForAnimationFrame();
    expect(onFillGap).not.toHaveBeenCalled();

    wheelUp(scroller);
    await waitFor(() =>
      expect(onFillGap).toHaveBeenCalledWith("g1", "older", expect.any(Function)),
    );
  });

  it("fills a gap already on screen as the conversation opens, from below while following", async () => {
    const onFillGap = vi.fn(async () => {});
    // Bottom-stick holds at open: the gap fills from below, so the rows it adds
    // push it up and away instead of keeping it on screen page after page.
    renderGapScroll(onFillGap, { top: 300, hasAbove: true }, { engaged: false });

    await waitFor(() =>
      expect(onFillGap).toHaveBeenCalledWith("g1", "older", expect.any(Function)),
    );
  });

  // Virtuoso's measurement corrections reach the scroller through its own
  // `scrollTo` and `scrollBy`, which the writer passes on and accounts for.
  it("keeps auto-scroll engaged during upward programmatic measurement corrections", () => {
    const scrollTo = vi.spyOn(HTMLElement.prototype, "scrollTo").mockImplementation(function (
      this: HTMLElement,
      options?: ScrollToOptions | number,
    ) {
      if (typeof options === "object") this.scrollTop = options.top ?? 0;
    });
    onTestFinished(() => scrollTo.mockRestore());
    const { result, scroller } = renderGapScroll(
      vi.fn(async () => {}),
      undefined,
      {
        engaged: false,
      },
    );

    for (const top of [900, 850]) {
      scroller.scrollTo({ top });
      act(() => {
        scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      });
    }

    expect(result.current.autoScrollEnabled).toBe(true);
  });

  // Virtuoso re-runs its `scrollerRef` effect whenever the ref changes: every
  // scroller listener and observer detaches and re-attaches, and the scroll
  // anchor guard drops its bridge mid-frame.
  it("keeps the scroll container ref stable across stick and gap-fill toggles", async () => {
    let resolveFill: () => void = () => {};
    const onFillGap = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveFill = resolve;
        }),
    );
    const { result, rerender, scroller } = renderGapScroll(onFillGap);
    const { scrollContainerRef } = result.current;

    act(() => {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
    });
    dispatchScroll(scroller, 900);
    await waitFor(() => expect(result.current.historyGapStatus.fillingGapId).toBe("g1"));
    expect(result.current.autoScrollEnabled).toBe(false);
    rerender({ conversationKey: "conversation-a", historyGaps: SHRUNK_GAPS });
    act(() => resolveFill());
    await waitFor(() => expect(onFillGap).toHaveBeenCalledTimes(2));

    expect(result.current.scrollContainerRef).toBe(scrollContainerRef);
  });
});

/**
 * A scroller following the bottom of a `height` px transcript in a 500 px
 * viewport, its offset clamped like a browser's. `setHeight` changes the
 * content height and clamps the offset, as layout would.
 */
function renderFollowingScroll(initialHeight = 2_000) {
  const hook = renderHook(() =>
    useAgentSessionScroll({
      blocks: [makeBlock("1"), makeBlock("2")],
      conversationKey: "conversation-a",
      liveOutput: false,
    }),
  );
  const scroller = document.createElement("div");
  let height = initialHeight;
  let top = 0;
  const clamp = (next: number): number => Math.min(Math.max(0, next), height - 500);
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => 500 });
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (next: number) => {
      top = clamp(next);
    },
  });
  act(() => hook.result.current.scrollContainerRef(scroller));
  onTestFinished(() => act(() => hook.result.current.scrollContainerRef(null)));
  /** The `scroll` event the browser sends once the offset moved. */
  const scrolled = (): void =>
    act(() => {
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
  const setHeight = (next: number): void => {
    height = next;
    top = clamp(top);
  };
  return { ...hook, scroller, scrolled, setHeight };
}

// A wheel or a key inside an HTML visual's frame goes to the frame's own
// document; the browser chains the scroll on to the transcript, which sees
// the scroll and no input. Measured live: bottom-stick stayed engaged 1,500
// px up, and the next growth anywhere (the visual resizing, a theme switch
// remounting it, a streamed line) pinned the reader back to the bottom.
describe("useAgentSessionScroll scrolls from input it never saw", () => {
  it("lets go of the bottom when the reader scrolls up from inside a frame", () => {
    const { result, scroller, scrolled, setHeight } = renderFollowingScroll();
    act(() => result.current.onTotalListHeightChanged(2_000));
    scrolled();
    expect(scroller.scrollTop).toBe(1_500);

    scroller.scrollTop = 1_200;
    scrolled();
    expect(result.current.autoScrollEnabled).toBe(false);

    // The visual grows in the last reply: the reader stays on it.
    setHeight(2_800);
    act(() => result.current.onTotalListHeightChanged(2_800));
    expect(scroller.scrollTop).toBe(1_200);
  });

  // A growth pin and the reader's scroll can land between two scroll events:
  // the view moved up from where the pin left it, not from the last event.
  it("lets go at the first scroll up from where the stream's pin left the view", () => {
    const { result, scroller, scrolled, setHeight } = renderFollowingScroll();
    act(() => result.current.onTotalListHeightChanged(2_000));
    scrolled();

    setHeight(2_400);
    act(() => result.current.onTotalListHeightChanged(2_400));
    scroller.scrollTop = 1_700;
    scrolled();

    expect(result.current.autoScrollEnabled).toBe(false);
  });

  // A slow trackpad inside a frame can move the offset a pixel or less per
  // event: those creeps add up instead of each slipping under the slack.
  it("lets go once a creep up of a pixel or less per event adds up", () => {
    const { result, scroller, scrolled } = renderFollowingScroll();
    act(() => result.current.onTotalListHeightChanged(2_000));
    scrolled();

    for (const top of [1_499.5, 1_499]) {
      scroller.scrollTop = top;
      scrolled();
      expect(result.current.autoScrollEnabled).toBe(true);
    }
    scroller.scrollTop = 1_498.5;
    scrolled();

    expect(result.current.autoScrollEnabled).toBe(false);
  });

  it("leaves those scrolls alone while a split-pane drag owns scroll", () => {
    const { result, scroller, scrolled } = renderFollowingScroll();
    act(() => result.current.onTotalListHeightChanged(2_000));
    scrolled();

    pushResize();
    try {
      scroller.scrollTop = 1_200;
      scrolled();
      expect(result.current.autoScrollEnabled).toBe(true);
    } finally {
      popResize();
    }
  });

  it("keeps following when the browser clamps the offset to a shorter end", () => {
    const { result, scroller, scrolled, setHeight } = renderFollowingScroll();
    act(() => result.current.onTotalListHeightChanged(2_000));
    scrolled();

    setHeight(1_800);
    scrolled();

    expect(scroller.scrollTop).toBe(1_300);
    expect(result.current.autoScrollEnabled).toBe(true);
  });

  it("leaves those scrolls to Virtuoso on iOS, where its corrections reach the scroller directly", () => {
    isIosMock.mockReturnValue(true);
    const { result, scroller, scrolled } = renderFollowingScroll();
    scroller.scrollTop = 1_500;
    scrolled();

    scroller.scrollTop = 1_200;
    scrolled();

    expect(result.current.autoScrollEnabled).toBe(true);
  });
});

function renderAnchoredScroll({
  naturalHeight: initialHeight = 2_000,
  scrollTop: initialScrollTop = 1_500,
  rowTop: initialRowTop = 100,
}: {
  naturalHeight?: number;
  scrollTop?: number;
  rowTop?: number;
} = {}) {
  const hook = renderHook(
    ({ conversationKey }: { conversationKey: string }) =>
      useAgentSessionScroll({
        blocks: [makeBlock("1"), makeBlock("2")],
        conversationKey,
        liveOutput: false,
      }),
    { initialProps: { conversationKey: "conversation-a" } },
  );
  const scroller = document.createElement("div");
  const list = document.createElement("div");
  list.setAttribute("data-testid", "virtuoso-item-list");
  const row = document.createElement("div");
  stubRow(row, 1000, initialRowTop, 200);
  row.appendChild(document.createElement("div")).setAttribute("data-block-id", "msg-1");
  list.appendChild(row);
  scroller.appendChild(list);
  let naturalHeight = initialHeight;
  let rawScrollTop = initialScrollTop;
  const positiveTranslateY = (): number => {
    const match = /translateY\((-?[\d.]+)px\)/.exec(list.style.transform);
    return match ? Math.max(0, Number(match[1])) : 0;
  };
  // Per CSS Transforms, a positive `translateY` expands scrollable overflow downward.
  const contentHeight = (): number =>
    Math.max(naturalHeight + positiveTranslateY(), Number.parseFloat(list.style.minHeight) || 0);
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => 500 });
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: contentHeight });
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    // Model browser layout clamping when `minHeight` or `translateY` drops below `scrollTop + clientHeight`.
    get: () => {
      rawScrollTop = Math.max(0, Math.min(rawScrollTop, contentHeight() - 500));
      return rawScrollTop;
    },
    set: (next: number) => {
      rawScrollTop = Math.max(0, Math.min(next, contentHeight() - 500));
    },
  });
  scroller.getBoundingClientRect = () => rect(0, 500);
  act(() => hook.result.current.scrollContainerRef(scroller));
  onTestFinished(() => act(() => hook.result.current.scrollContainerRef(null)));
  return {
    ...hook,
    scroller,
    list,
    row,
    setNaturalHeight: (next: number) => {
      naturalHeight = next;
    },
    setRawScrollTop: (next: number) => {
      rawScrollTop = next;
    },
    scrolled: () =>
      act(() => {
        scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      }),
  };
}

describe("useAgentSessionScroll bottom pinning", () => {
  it("keeps Virtuoso's own follow off outside iOS, and pins height changes to the real bottom", () => {
    isIosMock.mockReturnValue(false);
    const { result } = renderHook(() =>
      useAgentSessionScroll({
        blocks: [makeBlock("1"), makeBlock("2")],
        conversationKey: "conversation-a",
        liveOutput: false,
      }),
    );
    // `false`, not a callback: given any callback, Virtuoso also follows on
    // size increase and viewport shrink with its index scroll, which lands short.
    expect(result.current.followOutput).toBe(false);
    const scrollToIndex = vi.fn();
    result.current.virtuosoRef.current = { scrollToIndex } as unknown as VirtuosoHandle;
    const scroller = document.createElement("div");
    stubGeometry(scroller, 2_000, 500);
    act(() => result.current.scrollContainerRef(scroller));

    act(() => result.current.onTotalListHeightChanged(2_000));

    expect(scrollToIndex).not.toHaveBeenCalled();
    expect(scroller.scrollTop).toBe(1_500);
    act(() => result.current.scrollContainerRef(null));
  });

  it("hands a glide in flight to the scroll offset when the reader wheels up", () => {
    isIosMock.mockReturnValue(false);
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    onTestFinished(() => raf.mockRestore());
    const { result } = renderHook(() =>
      useAgentSessionScroll({
        blocks: [makeBlock("1"), makeBlock("2")],
        conversationKey: "conversation-a",
        liveOutput: true,
      }),
    );
    const scroller = document.createElement("div");
    const list = document.createElement("div");
    list.setAttribute("data-testid", "virtuoso-item-list");
    const row = list.appendChild(document.createElement("div"));
    scroller.appendChild(list);
    stubGeometry(scroller, 2_000, 500);
    let top = 1_468;
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (next: number) => {
        top = Math.min(Math.max(0, next), 1_500);
      },
    });
    act(() => result.current.scrollContainerRef(scroller));

    // A streamed line: pinned at once, the rows held 32 px down to glide up.
    act(() => result.current.onTotalListHeightChanged(2_000));
    expect(top).toBe(1_500);
    expect(row.style.transform).toContain("32px");

    // The reader wheels up mid-glide: the rows stay exactly where they are
    // seen, as scroll offset rather than transform, before the anchor guard
    // gets to measure them.
    act(() => {
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
    });
    expect(result.current.autoScrollEnabled).toBe(false);
    expect(row.style.transform).toBe("");
    expect(top).toBe(1_468);
    act(() => result.current.scrollContainerRef(null));
  });

  it("does not carry a glide in flight into the next conversation", () => {
    isIosMock.mockReturnValue(false);
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    onTestFinished(() => raf.mockRestore());
    const { result, rerender } = renderHook(
      ({ conversationKey }: { conversationKey: string }) =>
        useAgentSessionScroll({ blocks: [makeBlock("1")], conversationKey, liveOutput: true }),
      { initialProps: { conversationKey: "conversation-a" } },
    );
    const scroller = document.createElement("div");
    const list = document.createElement("div");
    list.setAttribute("data-testid", "virtuoso-item-list");
    const row = list.appendChild(document.createElement("div"));
    scroller.appendChild(list);
    stubGeometry(scroller, 2_000, 500);
    scroller.scrollTop = 1_468;
    act(() => result.current.scrollContainerRef(scroller));
    act(() => result.current.onTotalListHeightChanged(2_000));
    expect(row.style.transform).toContain("32px");

    rerender({ conversationKey: "conversation-b" });

    expect(row.style.transform).toBe("");
    act(() => result.current.scrollContainerRef(null));
  });

  it("lets Virtuoso follow output on iOS while bottom-stick holds", () => {
    isIosMock.mockReturnValue(true);
    const { result } = renderHook(() =>
      useAgentSessionScroll({
        blocks: [makeBlock("1"), makeBlock("2")],
        conversationKey: "conversation-a",
        liveOutput: false,
      }),
    );
    const follow = result.current.followOutput;
    expect(typeof follow === "function" ? follow(true) : follow).toBe("auto");
  });

  it("does not feed iOS height changes back into Virtuoso scrolling", () => {
    isIosMock.mockReturnValue(true);
    const { result } = renderHook(() =>
      useAgentSessionScroll({
        blocks: [makeBlock("1"), makeBlock("2")],
        conversationKey: "conversation-a",
        liveOutput: false,
      }),
    );
    const scrollToIndex = vi.fn();
    result.current.virtuosoRef.current = { scrollToIndex } as unknown as VirtuosoHandle;

    act(() => {
      result.current.onTotalListHeightChanged(200);
      result.current.onTotalListHeightChanged(300);
    });

    expect(scrollToIndex).not.toHaveBeenCalled();
  });

  it("keeps explicit iOS bottom navigation without raw scrollTop pinning", async () => {
    isIosMock.mockReturnValue(true);
    const { result } = renderHook(() =>
      useAgentSessionScroll({
        blocks: [makeBlock("1"), makeBlock("2")],
        conversationKey: "conversation-a",
        liveOutput: false,
      }),
    );
    const scrollToIndex = vi.fn();
    result.current.virtuosoRef.current = { scrollToIndex } as unknown as VirtuosoHandle;
    const scroller = document.createElement("div");
    stubGeometry(scroller, 2_000, 500);
    let scrollTop = 0;
    let scrollTopWrites = 0;
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
        scrollTopWrites += 1;
      },
    });

    act(() => {
      result.current.scrollContainerRef(scroller);
      result.current.scrollToBottom();
    });
    await waitForAnimationFrame();

    expect(scrollToIndex).toHaveBeenCalledOnce();
    expect(scrollTopWrites).toBe(0);
    act(() => result.current.scrollContainerRef(null));
  });

  it("clears an active anchor floor and bridge synchronously before pinning back to the bottom", () => {
    const { result, scroller, list, row, setNaturalHeight } = renderAnchoredScroll();

    // Scroll up, establish an anchor, then induce drift so the guard sets a floor (1_600px) and bridge.
    wheelUp(scroller);
    dispatchScroll(scroller, 1_100);
    stubRow(row, 1000, 180, 200);
    dispatchScroll(scroller, 1_100);
    expect(list.style.minHeight).toBe("1600px");
    expect(list.style.transform).toContain("translateY");

    // Re-engaging bottom-stick must drop both before `pinToEnd` reads `scrollHeight`
    // (1_450 - 500 = 950, not the 1_600 - 500 = 1_100 floor).
    scroller.scrollTop = 800;
    setNaturalHeight(1_450);
    act(() => result.current.onAtBottomStateChange(true));

    expect(list.style.minHeight).toBe("");
    expect(list.style.transform).toBe("");
    expect(scroller.scrollTop).toBe(950);
  });

  it("keeps bottom-stick engaged when dropping the anchor floor clamps scrollTop before a resize", () => {
    const { result, scroller, list, row, setNaturalHeight, setRawScrollTop, scrolled } =
      renderAnchoredScroll();

    // Set a 1_600px floor while scrollTop is 1_100, then shrink natural height to 1_450
    // so scrollTop stays propped at 1_050 above natural max (950).
    wheelUp(scroller);
    dispatchScroll(scroller, 1_100);
    stubRow(row, 1000, 180, 200);
    dispatchScroll(scroller, 1_100);
    expect(list.style.minHeight).toBe("1600px");
    setNaturalHeight(1_450);
    setRawScrollTop(1_050);

    // Re-engaging via `scrollToBottom` drops the floor (clamping scrollTop 1_050 → 950).
    act(() => result.current.scrollToBottom());
    expect(result.current.autoScrollEnabled).toBe(true);
    expect(scroller.scrollTop).toBe(950);

    // Content grows slightly before the browser delivers the clamp `scroll` event at 950:
    // bottom-stick must NOT mistake the clamp from 1_050 → 950 for an unseen upward scroll.
    setNaturalHeight(1_480);
    scrolled();
    expect(result.current.autoScrollEnabled).toBe(true);
  });

  it("notes the clamp after clearing both minHeight and a positive translateY bridge", () => {
    const { result, scroller, list, row, setNaturalHeight, scrolled } = renderAnchoredScroll({
      naturalHeight: 1_500,
      scrollTop: 1_000,
      rowTop: 180,
    });

    // Scroll up, then shrink content above so the guard applies a positive `translateY(80px)`
    // bridge (pending = -80) alongside its `minHeight` floor (`1_500px`).
    wheelUp(scroller);
    dispatchScroll(scroller, 1_000);
    stubRow(row, 1000, 100, 200);
    dispatchScroll(scroller, 1_000);
    expect(list.style.minHeight).toBe("1500px");
    expect(list.style.transform).toBe("translateY(80px)");

    // Programmatic scroll into the extra 80px overflow created by `translateY(80px)`
    // (`scrollTop = 1_060`, above natural max `1_000`) records `expectedTop = 1_060`
    // before its `scroll` event lands. Re-engaging clears both floor and transform;
    // clearing the transform clamps `scrollTop` down to `1_000` (already at the bottom,
    // so `pinToBottom` skips writing). `noteClamp()` must run AFTER transform removal
    // (and must not be omitted) so `expectedTop` updates to `1_000` instead of staying `1_060`.
    scroller.scrollTo({ top: 1_060 });
    expect(scroller.scrollTop).toBe(1_060);
    act(() => result.current.onAtBottomStateChange(true));
    expect(list.style.minHeight).toBe("");
    expect(list.style.transform).toBe("");
    expect(scroller.scrollTop).toBe(1_000);

    setNaturalHeight(1_530);
    scrolled();
    expect(result.current.autoScrollEnabled).toBe(true);
  });

  it("clears an active anchor floor and bridge when switching conversations", () => {
    const { rerender, scroller, list, row, setNaturalHeight } = renderAnchoredScroll();

    // Establish an active 1_600px floor and bridge in conversation A.
    wheelUp(scroller);
    dispatchScroll(scroller, 1_100);
    stubRow(row, 1000, 180, 200);
    dispatchScroll(scroller, 1_100);
    expect(list.style.minHeight).toBe("1600px");
    expect(list.style.transform).toContain("translateY");

    // Switch to shorter conversation B (naturalHeight = 1_200 → real bottom = 700, not 1_100).
    scroller.scrollTop = 400;
    setNaturalHeight(1_200);
    rerender({ conversationKey: "conversation-b" });

    expect(list.style.minHeight).toBe("");
    expect(list.style.transform).toBe("");
    expect(scroller.scrollTop).toBe(700);
  });
});
