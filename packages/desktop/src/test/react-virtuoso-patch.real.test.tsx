import { forwardRef, type ComponentPropsWithRef } from "react";
import { act, render } from "@/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StateSnapshot, VirtuosoHandle } from "react-virtuoso";

// The shared test setup mocks Virtuoso by rendering every item flat. This
// regression exercises the real library to guard `patches/react-virtuoso@4.18.24.patch`
// (`firstItemIndex` increases via `shiftWith` and ignoring stale entries past `totalCount - 1`).
vi.unmock("react-virtuoso");

const { Virtuoso } = await import("react-virtuoso");

const VIEWPORT_HEIGHT = 500;
const DEFAULT_ITEM_HEIGHT = 120;
const INITIAL_FIRST_ITEM_INDEX = 999_978;

const findItemList = (scroller: HTMLElement): HTMLElement | null =>
  scroller.querySelector<HTMLElement>('[data-testid="virtuoso-item-list"]');

const computeItemKey = (_index: number, id: string): string => id;
const itemContent = (_index: number, id: string) => <div data-row-id={id}>{id}</div>;

class ControllableResizeObserver {
  static readonly instances = new Set<ControllableResizeObserver>();
  readonly targets = new Set<Element>();

  constructor(private readonly callback: ResizeObserverCallback) {
    ControllableResizeObserver.instances.add(this);
  }

  observe(target: Element): void {
    this.targets.add(target);
    if (target instanceof HTMLElement && target.offsetParent === null) {
      Object.defineProperty(target, "offsetParent", {
        configurable: true,
        get: () => document.body,
      });
    }
    if (target instanceof HTMLElement && target.getAttribute("data-viewport-type") === "element") {
      target.getBoundingClientRect = () =>
        ({
          top: 0,
          bottom: VIEWPORT_HEIGHT,
          left: 0,
          right: 800,
          width: 800,
          height: VIEWPORT_HEIGHT,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect;
    }
  }

  unobserve(target: Element): void {
    this.targets.delete(target);
  }

  disconnect(): void {
    this.targets.clear();
    ControllableResizeObserver.instances.delete(this);
  }

  static flushAll(): void {
    for (const observer of [...ControllableResizeObserver.instances]) {
      if (observer.targets.size === 0) continue;
      const entries = [...observer.targets].map((target) => ({ target }) as ResizeObserverEntry);
      observer.callback(entries, observer as unknown as ResizeObserver);
    }
  }
}

describe("react-virtuoso shiftWith regression (real Virtuoso)", () => {
  beforeEach(() => {
    ControllableResizeObserver.instances.clear();
    vi.stubGlobal("ResizeObserver", ControllableResizeObserver);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    ControllableResizeObserver.instances.clear();
  });

  async function mountShiftHarness(lastRowHeight: number) {
    const items = Array.from({ length: 42 }, (_, index) => `row-${index}`);
    const heightById = new Map<string, number>([
      ["row-0", 80],
      ["row-1", 42],
      ["row-40", 1_200],
      ["row-41", lastRowHeight],
    ]);
    const handleRef: { current: VirtuosoHandle | null } = { current: null };
    const observedPaddingBottoms: Array<number | string | undefined> = [];
    let scrollerEl: HTMLElement | null = null;
    let cachedListEl: HTMLElement | null = null;
    let scrollTop = 0;

    const ObservedList = forwardRef<
      HTMLDivElement,
      ComponentPropsWithRef<"div"> & { context?: unknown }
    >(function ObservedList({ context: _context, style, ...props }, ref) {
      observedPaddingBottoms.push(style?.paddingBottom);
      return <div ref={ref} style={style} {...props} />;
    });
    const components = { List: ObservedList };

    const itemSize = (el: HTMLElement): number => {
      const id = el.firstElementChild?.getAttribute("data-row-id");
      return (id ? heightById.get(id) : undefined) ?? DEFAULT_ITEM_HEIGHT;
    };

    const scrollerRef = (el: HTMLElement | Window | null): void => {
      if (!(el instanceof HTMLElement) || el === scrollerEl) return;
      scrollerEl = el;
      Object.defineProperty(el, "offsetHeight", {
        configurable: true,
        get: () => VIEWPORT_HEIGHT,
      });
      Object.defineProperty(el, "clientHeight", {
        configurable: true,
        get: () => VIEWPORT_HEIGHT,
      });
      Object.defineProperty(el, "scrollHeight", {
        configurable: true,
        get: () => {
          cachedListEl ??= findItemList(el);
          if (!cachedListEl) return VIEWPORT_HEIGHT;
          let childrenHeight = 0;
          for (const child of cachedListEl.children) {
            if (child instanceof HTMLElement) childrenHeight += itemSize(child);
          }
          return (
            (Number.parseFloat(cachedListEl.style.paddingTop) || 0) +
            childrenHeight +
            (Number.parseFloat(cachedListEl.style.paddingBottom) || 0)
          );
        },
      });
      Object.defineProperty(el, "scrollTop", {
        configurable: true,
        get: () => scrollTop,
        set: (next: number) => {
          scrollTop = Math.max(0, next);
        },
      });
      el.scrollTo = ((arg?: ScrollToOptions | number, y?: number) => {
        el.scrollTop = typeof arg === "number" ? (y ?? 0) : (arg?.top ?? scrollTop);
      }) as typeof el.scrollTo;
      el.scrollBy = ((arg?: ScrollToOptions | number, y?: number) => {
        el.scrollTop = scrollTop + (typeof arg === "number" ? (y ?? 0) : (arg?.top ?? 0));
      }) as typeof el.scrollBy;
    };

    const renderList = (data: string[], firstItemIndex: number) => (
      <Virtuoso
        ref={handleRef}
        scrollerRef={scrollerRef}
        components={components}
        data={data}
        firstItemIndex={firstItemIndex}
        defaultItemHeight={DEFAULT_ITEM_HEIGHT}
        skipAnimationFrameInResizeObserver
        itemSize={itemSize}
        computeItemKey={computeItemKey}
        itemContent={itemContent}
      />
    );

    const { container, rerender } = render(renderList(items, INITIAL_FIRST_ITEM_INDEX));
    const list = findItemList(container);
    expect(list).not.toBeNull();
    cachedListEl = list;
    list!.style.rowGap = "0px";

    const flushMeasurements = () => {
      act(() => {
        ControllableResizeObserver.flushAll();
      });
    };
    const scrollTo = (nextTop: number) => {
      scrollTop = nextTop;
      act(() => {
        scrollerEl!.dispatchEvent(new Event("scroll"));
      });
    };
    const scrollToBottom = () => {
      scrollTo(Math.max(0, scrollerEl!.scrollHeight - VIEWPORT_HEIGHT));
      flushMeasurements();
      scrollTo(Math.max(0, scrollerEl!.scrollHeight - VIEWPORT_HEIGHT));
      flushMeasurements();
    };
    const getState = (): Promise<StateSnapshot> =>
      new Promise((resolve) => {
        handleRef.current!.getState(resolve);
      });
    const update = (data: string[], firstItemIndex: number) => {
      rerender(renderList(data, firstItemIndex));
    };

    // Measure the bottom rows (1,200px tall visual at row-40 and lastRowHeight at row-41).
    flushMeasurements();
    scrollToBottom();
    const stateAtInitialBottom = await getState();
    expect(stateAtInitialBottom.ranges.some((range) => range.size === 1_200)).toBe(true);
    expect(stateAtInitialBottom.ranges.some((range) => range.size === lastRowHeight)).toBe(true);

    return {
      items,
      heightById,
      observedPaddingBottoms,
      list: list!,
      scrollTo,
      scrollToBottom,
      flushMeasurements,
      getState,
      update,
    };
  }

  async function runShiftWithScenario(lastRowHeight: number) {
    const harness = await mountShiftHarness(lastRowHeight);

    // Scroll to top, then close a gap with `addedDisplayRows = -1` (42 → 41, firstItemIndex +1).
    harness.scrollTo(0);
    harness.flushMeasurements();
    const afterGapClose = harness.items.filter((id) => id !== "row-1");
    harness.update(afterGapClose, INITIAL_FIRST_ITEM_INDEX + 1);

    // Measure a visible top row — previously this overwrote `shiftWith` from a stale `Et`
    // scan accumulator and resurrected ghost entries past `data.length`.
    harness.heightById.set("row-0", 92);
    harness.flushMeasurements();

    const stateAfterShift = await harness.getState();
    expect(
      stateAfterShift.ranges.filter((range) => range.startIndex > afterGapClose.length),
    ).toEqual([]);
    expect(stateAfterShift.ranges).toContainEqual({
      startIndex: afterGapClose.length - 2,
      endIndex: afterGapClose.length - 2,
      size: 1_200,
    });
    expect(stateAfterShift.ranges).toContainEqual({
      startIndex: afterGapClose.length - 1,
      endIndex: afterGapClose.length - 1,
      size: lastRowHeight,
    });

    // Return to the bottom and verify zero trailing padding and the real last row rendered.
    harness.scrollToBottom();
    const stateAtBottom = await harness.getState();
    expect(stateAtBottom.ranges.filter((range) => range.startIndex > afterGapClose.length)).toEqual(
      [],
    );
    expect(harness.observedPaddingBottoms.at(-1)).toBe(0);
    expect(Number.parseFloat(harness.list.style.paddingBottom) || 0).toBe(0);
    const renderedIds = [...harness.list.querySelectorAll("[data-row-id]")].map((el) =>
      el.getAttribute("data-row-id"),
    );
    expect(renderedIds.at(-1)).toBe("row-41");
  }

  it("does not resurrect ghost tail sizes or negative/frozen paddingBottom when last row is shorter than defaultItemHeight", async () => {
    await runShiftWithScenario(42);
  });

  it("does not leave positive empty paddingBottom when last row is taller than defaultItemHeight", async () => {
    await runShiftWithScenario(257);
  });

  it("ignores stale 42px and 257px measurements at data.length both at the bottom and while scrolled up", async () => {
    const harness = await mountShiftHarness(42);
    const staleChild = document.createElement("div");
    staleChild.dataset.index = String(harness.items.length);
    staleChild.dataset.knownSize = "0";
    const staleInner = document.createElement("div");
    staleInner.setAttribute("data-row-id", "stale-tail");
    staleChild.appendChild(staleInner);

    try {
      // At the bottom: stale rows at `data.length` (shorter `42px` → previously -78px,
      // taller `257px` → previously +137px empty bottom void) must keep offsetBottom at 0.
      harness.list.appendChild(staleChild);
      for (const staleHeight of [42, 257]) {
        harness.heightById.set("stale-tail", staleHeight);
        harness.observedPaddingBottoms.length = 0;
        harness.flushMeasurements();

        expect(harness.observedPaddingBottoms.length).toBeGreaterThan(0);
        expect(
          harness.observedPaddingBottoms.every((value) => typeof value === "number" && value >= 0),
        ).toBe(true);
        expect(harness.observedPaddingBottoms.at(-1)).toBe(0);
        expect(Number.parseFloat(harness.list.style.paddingBottom) || 0).toBe(0);
      }
      staleChild.remove();

      // While scrolled to the top (`offsetBottom > 0`): injecting stale measurements at
      // `data.length` must not shift `offsetBottom` downward (-78px) or upward (+137px).
      harness.scrollTo(0);
      harness.flushMeasurements();
      const baselineOffsetBottom = harness.observedPaddingBottoms.at(-1);
      expect(typeof baselineOffsetBottom).toBe("number");
      expect(baselineOffsetBottom as number).toBeGreaterThan(0);

      harness.list.appendChild(staleChild);
      for (const staleHeight of [42, 257]) {
        harness.heightById.set("stale-tail", staleHeight);
        harness.observedPaddingBottoms.length = 0;
        harness.flushMeasurements();

        expect(harness.observedPaddingBottoms.at(-1)).toBe(baselineOffsetBottom);
      }
    } finally {
      staleChild.remove();
    }
  });
});
