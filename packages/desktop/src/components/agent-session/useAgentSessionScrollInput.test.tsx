import { act, render } from "@/test-utils";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { useAgentSessionScrollInput } from "./useAgentSessionScrollInput";
import { popResize, pushResize } from "@/lib/resize-coordinator";
import type { ScrollRef } from "./agent-session-scroll-utils";
import { StreamScrollWriter } from "./stream-scroll-writer";

// `observeListGrowth` opts out on iOS entirely; drive that branch explicitly.
const isIosMock = vi.fn(() => false);
vi.mock("@/lib/is-ios", () => ({ isIos: () => isIosMock() }));

// The streaming bottom-pin lives in `observeListGrowth`: a MutationObserver on
// Virtuoso's item list that pins `scrollTop = scrollHeight` when the
// conversation grows, gated on bottom-stick / suppression / resize. The global
// Virtuoso test mock renders no item-list node, so the observer is unreachable
// through AgentSession integration tests — we drive the hook's ref directly
// against a hand-built scroller + item-list instead.

const noop = (): void => {};

// Stable ref params (identity must not change across re-renders, or the
// callback ref would detach/reattach the observer).
const stickRef = { current: true };
const params = {
  scrollerElRef: { current: null as HTMLElement | null },
  stickRef,
  writer: new StreamScrollWriter({
    isFollowing: () => stickRef.current,
    isLiveOutput: () => false,
    prepareJump: () => noop,
  }),
  // The guard is unit-tested on its own (stream-scroll-anchor.test.ts).
  anchorGuard: { attach: vi.fn(), detach: vi.fn() },
  lastScrollTopRef: { current: 0 },
  userScrollIntentRef: { current: false },
  suppressScrollIntentRef: { current: false },
  setAutoScrollEnabled: noop,
  onScrollActivity: noop,
  onUserInput: noop,
  pinToEnd: noop,
};

let scrollRef: ScrollRef;
function Harness(): null {
  scrollRef = useAgentSessionScrollInput(params);
  return null;
}

interface Scroller {
  scroller: HTMLElement;
  list: HTMLElement;
  /** Append a row AND grow `scrollHeight`, the way streamed content does. */
  appendRow: (heightPx?: number) => void;
  /** Mutate the list WITHOUT changing `scrollHeight` (a Virtuoso re-render). */
  touchList: () => void;
  /** Number of `scrollTop` assignments — a browser emits one `scroll` event each. */
  writes: () => number;
  /** Number of `scrollHeight` reads — each one forces a synchronous layout. */
  geometryReads: () => number;
}

function buildScroller(scrollHeight = 1000, clientHeight = 400): Scroller {
  const scroller = document.createElement("div");
  const list = document.createElement("div");
  list.setAttribute("data-testid", "virtuoso-item-list");
  scroller.appendChild(list);
  document.body.appendChild(scroller);
  let height = scrollHeight;
  let reads = 0;
  Object.defineProperty(scroller, "scrollHeight", {
    configurable: true,
    get: () => {
      reads += 1;
      return height;
    },
  });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => clientHeight });
  // jsdom doesn't clamp `scrollTop` to `scrollHeight - clientHeight` the way a
  // browser does, so model that here — otherwise a pin could "succeed" at a
  // position no real scroller can reach.
  let top = 0;
  let writes = 0;
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (next: number) => {
      writes += 1;
      top = Math.min(Math.max(0, next), Math.max(0, height - clientHeight));
    },
  });
  return {
    scroller,
    list,
    appendRow: (heightPx = 100) => {
      act(() => {
        height += heightPx;
        list.appendChild(document.createElement("div"));
      });
    },
    touchList: () => {
      act(() => {
        list.setAttribute("data-touched", String(Math.random()));
      });
    },
    writes: () => writes,
    geometryReads: () => reads,
  };
}

// MutationObserver records are delivered on the microtask queue; a macrotask
// tick flushes them.
async function flushMutations(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
}

describe("useAgentSessionScrollInput — streaming bottom-pin", () => {
  afterEach(() => {
    params.stickRef.current = true;
    params.scrollerElRef.current = null;
    isIosMock.mockReturnValue(false);
    document.body.innerHTML = "";
  });

  // On iOS the pin fights Virtuoso's deviation-based correction and the two
  // never converge — measured at ~30 React commits/s of the whole app on an
  // installed PWA, which wedges the UI and trips React error #185. Virtuoso's
  // own `followOutput` covers bottom-stick there.
  it("never pins on iOS", async () => {
    isIosMock.mockReturnValue(true);
    render(<Harness />);
    const { scroller, appendRow, writes } = buildScroller();
    act(() => scrollRef(scroller));

    appendRow();
    await flushMutations();
    appendRow();
    await flushMutations();

    expect(writes()).toBe(0);
  });

  it("pins scrollTop to the bottom when the item list grows while stuck", async () => {
    render(<Harness />);
    const { scroller, appendRow } = buildScroller();
    act(() => scrollRef(scroller));

    appendRow();
    await flushMutations();

    expect(scroller.scrollTop).toBe(700);
  });

  // Bottom-stick is disengaged by the input handlers, which for a scrollbar
  // drag or a keypress only fire once the `scroll` event lands — so there is a
  // window where the reader has moved but stick is still engaged. Virtuoso
  // re-renders on scroll and that re-render is a mutation, so an observer that
  // pinned on any mutation would drag the view straight back to the bottom.
  // Caught in the running app, not by the assertions below it.
  it("does not fight a scroll that has not disengaged bottom-stick yet", async () => {
    render(<Harness />);
    const { scroller, appendRow, touchList } = buildScroller();
    act(() => scrollRef(scroller));
    appendRow();
    await flushMutations();
    expect(scroller.scrollTop).toBe(700);

    // Reader drags upward; stick has not flipped off yet.
    scroller.scrollTop = 500;
    touchList();
    await flushMutations();

    expect(scroller.scrollTop).toBe(500);
  });

  // Regression: the pin used to write `scrollTop` unconditionally. Each write
  // emits a `scroll` event, Virtuoso re-renders on it, that commit mutates the
  // list, and the observer fires again — a self-sustaining loop that pegged the
  // main thread on an iOS standalone PWA. Once pinned, mutations must not write.
  it("does not rewrite scrollTop once the view is already pinned", async () => {
    render(<Harness />);
    const { scroller, appendRow, touchList, writes } = buildScroller();
    act(() => scrollRef(scroller));

    appendRow();
    await flushMutations();
    expect(writes()).toBe(1);

    touchList();
    await flushMutations();
    touchList();
    await flushMutations();

    expect(writes()).toBe(1);
    expect(scroller.scrollTop).toBe(700);
  });

  // WebKit reports a fractional `scrollTop` while `scrollHeight`/`clientHeight`
  // are rounded, so an exact equality guard would never hold and every mutation
  // would rewrite the position — the same loop by another route.
  it("treats a sub-pixel gap as already pinned", async () => {
    render(<Harness />);
    const { scroller, appendRow, writes } = buildScroller();
    act(() => scrollRef(scroller));
    // Grow first, then sit a fraction of a pixel above the bottom.
    appendRow();
    await flushMutations();
    scroller.scrollTop = 699.5;
    const before = writes();

    appendRow(0.4);
    await flushMutations();

    expect(writes()).toBe(before);
  });

  // The callback runs on every mutation batch while an agent streams. Reading
  // `scrollHeight` forces a synchronous layout of the whole transcript, so the
  // paths that exist to do nothing — reader scrolled up, recap animation, split
  // -pane drag — must bail before touching geometry, not after.
  it("reads no geometry on the paths that cannot pin", async () => {
    render(<Harness />);
    const { scroller, appendRow, touchList, geometryReads } = buildScroller();
    params.stickRef.current = false;
    act(() => scrollRef(scroller));
    const before = geometryReads();

    appendRow();
    await flushMutations();
    touchList();
    await flushMutations();

    expect(geometryReads()).toBe(before);
  });

  it("does not pin when bottom-stick is disengaged", async () => {
    render(<Harness />);
    const { scroller, appendRow } = buildScroller();
    params.stickRef.current = false;
    act(() => scrollRef(scroller));

    appendRow();
    await flushMutations();

    expect(scroller.scrollTop).toBe(0);
  });

  it("does not pin while a split-pane resize is in flight", async () => {
    render(<Harness />);
    const { scroller, appendRow } = buildScroller();
    act(() => scrollRef(scroller));

    pushResize();
    try {
      appendRow();
      await flushMutations();
      expect(scroller.scrollTop).toBe(0);
    } finally {
      popResize();
    }
  });

  it("disconnects the observer once the scroller detaches", async () => {
    render(<Harness />);
    const { scroller, appendRow } = buildScroller();
    act(() => scrollRef(scroller));
    act(() => scrollRef(null));

    appendRow();
    await flushMutations();

    expect(scroller.scrollTop).toBe(0);
  });

  // The working cursor appears in Virtuoso's footer, beside the list: that
  // growth is pinned too, in the same frame, but never glided — sliding the
  // rows down over the cursor would clip the message it appeared under.
  it("pins footer growth without gliding the rows", async () => {
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    onTestFinished(() => raf.mockRestore());
    render(<Harness />);
    const { scroller, list } = buildScroller();
    const row = list.appendChild(document.createElement("div"));
    const footer = document.createElement("div");
    let footerHeight = 40;
    Object.defineProperty(footer, "offsetHeight", { configurable: true, get: () => footerHeight });
    scroller.appendChild(footer);
    let height = 1000;
    let top = 600;
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => height });
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (next: number) => {
        top = Math.min(Math.max(0, next), height - 400);
      },
    });
    act(() => scrollRef(scroller));

    act(() => {
      footerHeight = 72;
      height = 1032;
      footer.appendChild(document.createElement("div"));
    });
    await flushMutations();

    expect(scroller.scrollTop).toBe(632);
    expect(row.style.transform).toBe("");
    act(() => scrollRef(null));
  });

  // The composer growing a line shrinks the viewport without any list
  // mutation; Virtuoso no longer follows that off iOS, so the hook re-pins.
  it("re-pins when the viewport shrinks while stuck, not when it grows", () => {
    const resizeCallbacks: ResizeObserverCallback[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: ResizeObserverCallback) {
          resizeCallbacks.push(callback);
        }
        observe(): void {}
        disconnect(): void {}
      },
    );
    try {
      render(<Harness />);
      const scroller = document.createElement("div");
      const list = document.createElement("div");
      list.setAttribute("data-testid", "virtuoso-item-list");
      scroller.appendChild(list);
      let viewport = 400;
      Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => 1000 });
      Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => viewport });
      scroller.scrollTop = 600;
      act(() => scrollRef(scroller));
      const resized = (): void =>
        resizeCallbacks.forEach((callback) => callback([], {} as ResizeObserver));

      viewport = 360;
      resized();
      expect(scroller.scrollTop).toBe(640);

      viewport = 420;
      scroller.scrollTop = 580;
      resized();
      expect(scroller.scrollTop).toBe(580);

      // A shrink while a split-pane drag owns scroll stays pending: the next
      // resize after the drag still pins, even though it is not a shrink.
      pushResize();
      try {
        viewport = 380;
        resized();
        expect(scroller.scrollTop).toBe(580);
      } finally {
        popResize();
      }
      resized();
      expect(scroller.scrollTop).toBe(620);
      act(() => scrollRef(null));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // A wheel inside an HTML visual's frame reaches the transcript as a scroll
  // with no input: bottom-stick must let go there too, or the visuals
  // remounting on a theme switch grow the list and pin the reader back down.
  it("stops pinning growth once the reader scrolled up from inside a frame", async () => {
    const setAutoScrollEnabled = vi.fn((enabled: boolean) => {
      params.stickRef.current = enabled;
    });
    function FrameHarness(): null {
      scrollRef = useAgentSessionScrollInput({ ...params, setAutoScrollEnabled });
      return null;
    }
    render(<FrameHarness />);
    const { scroller, appendRow } = buildScroller();
    act(() => scrollRef(scroller));
    const scrolled = (): void =>
      act(() => {
        scroller.dispatchEvent(new Event("scroll"));
      });
    appendRow();
    await flushMutations();
    // The pin's own scroll event: the writer wrote it, stick holds.
    scrolled();
    expect(scroller.scrollTop).toBe(700);
    expect(setAutoScrollEnabled).not.toHaveBeenCalled();

    scroller.scrollTop = 500;
    scrolled();
    expect(setAutoScrollEnabled).toHaveBeenCalledExactlyOnceWith(false);

    appendRow(300);
    await flushMutations();
    expect(scroller.scrollTop).toBe(500);
    act(() => scrollRef(null));
  });

  // The browser clamps a view at the end of a shorter transcript and sends a
  // `scroll` event with no input; when content grows back before that event
  // (a visual reporting a smaller height, then its own again), the view sits
  // above the end. That is still the stream's doing, not the reader's.
  describe("a clamp the content grew back from", () => {
    const resizeCallbacks: ResizeObserverCallback[] = [];
    afterEach(() => {
      resizeCallbacks.length = 0;
      vi.unstubAllGlobals();
    });

    /** A 400 px viewport at the end of `height` px; reading geometry lays it out, clamping like a browser. */
    function clampingScroller(height: number) {
      const scroller = document.createElement("div");
      const list = scroller.appendChild(document.createElement("div"));
      list.setAttribute("data-testid", "virtuoso-item-list");
      const row = list.appendChild(document.createElement("div"));
      let content = height;
      let top = height - 400;
      const layout = (): void => {
        top = Math.min(top, Math.max(0, content - 400));
      };
      Object.defineProperty(scroller, "scrollHeight", {
        configurable: true,
        get: () => {
          layout();
          return content;
        },
      });
      Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => 400 });
      Object.defineProperty(scroller, "scrollTop", {
        configurable: true,
        get: () => {
          layout();
          return top;
        },
        set: (next: number) => {
          top = Math.min(Math.max(0, next), Math.max(0, content - 400));
        },
      });
      const scrolled = (): void =>
        act(() => {
          scroller.dispatchEvent(new Event("scroll"));
        });
      const setHeight = (next: number): void => {
        content = next;
      };
      return { scroller, row, scrolled, setHeight, layout };
    }

    function renderReleasing() {
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(callback: ResizeObserverCallback) {
            resizeCallbacks.push(callback);
          }
          observe(): void {}
          disconnect(): void {}
        },
      );
      const setAutoScrollEnabled = vi.fn((enabled: boolean) => {
        params.stickRef.current = enabled;
      });
      function ReleaseHarness(): null {
        scrollRef = useAgentSessionScrollInput({ ...params, setAutoScrollEnabled });
        return null;
      }
      render(<ReleaseHarness />);
      /** A rendering's `ResizeObserver` callbacks, once its layout ran. */
      const laidOut = (): void =>
        resizeCallbacks.forEach((callback) => callback([], {} as ResizeObserver));
      return { setAutoScrollEnabled, laidOut };
    }

    it("keeps following when the clamp was laid out in a frame before", () => {
      const { setAutoScrollEnabled, laidOut } = renderReleasing();
      const { scroller, scrolled, setHeight, layout } = clampingScroller(1000);
      act(() => scrollRef(scroller));

      // A rendering lays the shorter transcript out, clamping the offset.
      setHeight(800);
      layout();
      laidOut();
      setHeight(1000);
      scrolled();
      expect(setAutoScrollEnabled).not.toHaveBeenCalled();

      // The reader's own scroll up afterwards still lets go.
      scroller.scrollTop = 300;
      scrolled();
      expect(setAutoScrollEnabled).toHaveBeenCalledExactlyOnceWith(false);
      act(() => scrollRef(null));
    });

    it("keeps following when the growth pin's own layout read clamped it", async () => {
      const { setAutoScrollEnabled } = renderReleasing();
      const { scroller, row, scrolled, setHeight } = clampingScroller(1000);
      act(() => scrollRef(scroller));

      act(() => {
        setHeight(800);
        row.remove();
      });
      await flushMutations();
      setHeight(1000);
      scrolled();

      expect(setAutoScrollEnabled).not.toHaveBeenCalled();
      act(() => scrollRef(null));
    });
  });

  it("attaches the scroll anchor guard with the scroller and detaches it after", () => {
    const { attach, detach } = params.anchorGuard;
    attach.mockClear();
    render(<Harness />);
    const { scroller } = buildScroller();

    act(() => scrollRef(scroller));
    expect(attach).toHaveBeenCalledExactlyOnceWith(scroller, params.writer);

    detach.mockClear();
    act(() => scrollRef(null));
    expect(detach).toHaveBeenCalledOnce();
    expect(attach).toHaveBeenCalledOnce();
  });
});
