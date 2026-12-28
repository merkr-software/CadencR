import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render } from "@/test-utils";
import { announceTabMove } from "@/components/feature-layout/tab-moves";
import { suppressAutoScrollPin } from "@/lib/agent-scroll-suppression";
import { TranscriptLayout } from "@/test/transcript-layout";
import type { DisplayItem } from "@/types/agent-stream";
import { TranscriptList } from "./TranscriptList";
import { TranscriptScroll } from "./transcript-scroll";

let layout: TranscriptLayout;
/** Each test runs after the one before it: the window a change is announced in is global. */
let now = Date.now();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
  vi.setSystemTime((now += 60_000));
  layout = new TranscriptLayout();
  layout.install();
});

afterEach(() => {
  vi.useRealTimers();
  delete document.documentElement.dataset.animations;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function row(key: string, content = key): DisplayItem {
  return { kind: "block", key, block: { id: key, type: "text", content } };
}

const rows = (count: number, prefix = "r", content?: string): DisplayItem[] =>
  Array.from({ length: count }, (_, index) => row(`${prefix}${index}`, content));

/** Estimated much taller than the 100 px it measures. */
const LONG = "x".repeat(900);

const GAP: DisplayItem = {
  kind: "gap",
  key: "gap:1",
  gap: { id: "1", afterId: 1, beforeId: 100 },
};

function renderItem(item: DisplayItem) {
  return item.kind === "gap" ? <div data-history-gap-id={item.gap.id} /> : <p>{item.key}</p>;
}

function setup(
  items: DisplayItem[],
  render_ = renderItem,
  isLive = () => false,
  footer: ReactNode = "end",
) {
  const scroll = new TranscriptScroll(isLive);
  const view = (next: DisplayItem[]) => (
    <TranscriptList
      scroll={scroll}
      items={next}
      renderItem={render_}
      header={null}
      footer={footer}
    />
  );
  const { rerender } = render(view(items));
  layout.run(12);
  layout.writes.length = 0;
  return {
    scroll,
    show: (next: DisplayItem[]) => {
      rerender(view(next));
      layout.run(6);
    },
  };
}

const mounted = (): string[] =>
  [...layout.scroller.querySelectorAll("[data-row-key]")].map(
    (element) => element.getAttribute("data-row-key") ?? "",
  );

/** The reader's scroll is over: its momentum has died down. */
function comeToRest(): void {
  act(() => vi.advanceTimersByTime(400));
  layout.frame();
}

/** Where the last row's bottom edge stands when the view is at the end. */
const LAST_ROW_BOTTOM = 600 - 40;
const bottomOf = (key: string): number => {
  const element = layout.row(key);
  return layout.topOf(element) + (element ? layout.heightOf(element) : 0);
};

function scrollUp(px: number): void {
  for (let left = px; left > 0; left -= 50) layout.scroll(-Math.min(50, left));
}

describe("TranscriptList at the end", () => {
  it("opens on the last rows, with only the rows around the view mounted", () => {
    const { scroll } = setup(rows(500));
    expect(layout.topOf(layout.row("r499"))).toBe(600 - 40 - 100);
    expect(mounted().length).toBeLessThan(40);
    expect(scroll.isFollowing()).toBe(true);
  });

  it("stays on the last row as anything grows, without a scroll write", () => {
    const { scroll, show } = setup(rows(50));
    layout.rowHeights.set("r48", 900);
    layout.frame();
    show([...rows(50), row("reply")]);
    layout.rowHeights.set("reply", 400);
    layout.frame();
    expect(layout.topOf(layout.row("reply"))).toBe(600 - 40 - 400);
    expect(scroll.isFollowing()).toBe(true);
    expect(layout.writes).toEqual([]);
  });

  it("lets go when the reader scrolls up a little, whatever input moved it", () => {
    const { scroll } = setup(rows(50));
    layout.scroll(-20);
    expect(scroll.isFollowing()).toBe(false);
  });

  it("leaves the reader who scrolled up a little where they are, at rest and as rows come", () => {
    const { scroll, show } = setup(rows(50));
    layout.scroll(-20);
    comeToRest();
    layout.run(10);
    expect(scroll.isFollowing()).toBe(false);
    expect(bottomOf("r49")).toBe(LAST_ROW_BOTTOM + 20);
    show([...rows(50), row("reply")]);
    comeToRest();
    expect(bottomOf("r49")).toBeCloseTo(LAST_ROW_BOTTOM + 20);
    expect(scroll.isFollowing()).toBe(false);
  });

  it("follows again once the reader is nearly back at the bottom, and goes the rest of the way", () => {
    const { scroll } = setup(rows(50));
    scrollUp(400);
    layout.scroll(370);
    expect(scroll.isFollowing()).toBe(true);
    expect(bottomOf("r49")).toBe(LAST_ROW_BOTTOM + 30);
    comeToRest();
    layout.run(12);
    expect(bottomOf("r49")).toBe(LAST_ROW_BOTTOM);
    expect(scroll.isFollowing()).toBe(true);
  });

  it("counts the last row in view as the end, however tall the blank under it", () => {
    layout.footer = 76;
    const blank = <div data-stream-end-gap data-test-height="76" />;
    const { scroll } = setup(rows(50), renderItem, () => false, blank);
    scrollUp(400);
    layout.scroll(320);
    expect(scroll.isFollowing()).toBe(true);
  });

  it("lets go of it however slowly the reader drags away", () => {
    const { scroll } = setup(rows(50));
    for (let step = 0; step < 100; step += 1) layout.scroll(-0.4);
    expect(scroll.isFollowing()).toBe(false);
  });

  it("goes the rest of the way at once with animations off", () => {
    document.documentElement.dataset.animations = "off";
    setup(rows(50));
    scrollUp(400);
    layout.scroll(370);
    comeToRest();
    expect(bottomOf("r49")).toBe(LAST_ROW_BOTTOM);
  });

  it("keeps following the reader back at the end while a reply grew under them", () => {
    const { scroll } = setup(rows(50));
    scrollUp(600);
    // Not at rest: taken off the content's end, which the reader then reaches.
    layout.rowHeights.set("r49", 130);
    layout.frame();
    layout.scroll(10_000);
    expect(scroll.isFollowing()).toBe(true);
    comeToRest();
    layout.run(12);
    expect(scroll.isFollowing()).toBe(true);
    expect(bottomOf("r49")).toBe(LAST_ROW_BOTTOM);
  });

  it("tells who listens for sizes when a row grows, which sends no scroll at the end", () => {
    const { scroll } = setup(rows(50));
    const [onScroll, onResize] = [vi.fn(), vi.fn()];
    scroll.subscribeScroll(onScroll);
    scroll.subscribeResize(onResize);
    layout.rowHeights.set("r49", 900);
    layout.frame();
    expect(onResize).toHaveBeenCalled();
    expect(onScroll).not.toHaveBeenCalled();
  });

  it("keeps the rows where they are when the reader leaves it during a glide", () => {
    const { scroll } = setup(rows(50), renderItem, () => true);
    layout.rowHeights.set("r49", 200);
    layout.frame();
    const gliding = layout.row("r48")?.style.transform ?? "";
    const offset = Number(/translateY\(([\d.]+)px\)/.exec(gliding)?.[1]);
    expect(offset).toBeGreaterThan(50);
    const shown = layout.topOf(layout.row("r48"));
    layout.scroll(-10);
    expect(scroll.isFollowing()).toBe(false);
    expect(layout.row("r48")?.style.transform).toBe("");
    expect(layout.topOf(layout.row("r48"))).toBeCloseTo(shown + 10);
  });

  it("glides over the last line alone after the reader came back to it through others", () => {
    const { scroll } = setup(rows(50), renderItem, () => true);
    scrollUp(400);
    for (let height = 122; height <= 232; height += 22) {
      layout.rowHeights.set("r49", height);
      layout.scroll(70);
    }
    layout.scroll(10_000);
    comeToRest();
    layout.run(12);
    expect(scroll.isFollowing()).toBe(true);
    layout.rowHeights.set("r49", 254);
    layout.frame();
    expect(layout.row("r48")?.style.transform).toBe("translateY(22px)");
  });

  it("follows a reply started from a short transcript the reader had nudged", () => {
    const { scroll } = setup(rows(6), renderItem, () => true);
    layout.scroll(-30);
    comeToRest();
    expect(scroll.isFollowing()).toBe(true);
    for (let height = 144; height <= 600; height += 44) {
      layout.rowHeights.set("r5", height);
      layout.frame();
      act(() => vi.advanceTimersByTime(16));
    }
    comeToRest();
    layout.run(20);
    expect(scroll.isFollowing()).toBe(true);
    expect(bottomOf("r5")).toBe(LAST_ROW_BOTTOM);
  });

  it("does not take a bounce past the end for the reader leaving it", () => {
    const { scroll } = setup(rows(50));
    layout.scroll(30);
    layout.scroll(-3);
    expect(scroll.isFollowing()).toBe(true);
  });
});

describe("TranscriptList while the reader is scrolled up", () => {
  it("holds their line as a reply streams in below", () => {
    const { show, scroll } = setup(rows(60));
    scrollUp(1000);
    comeToRest();
    const reading = layout.row("r44");
    const before = layout.topOf(reading);
    show([...rows(60), row("reply")]);
    layout.rowHeights.set("reply", 700);
    layout.frame();
    expect(layout.topOf(reading)).toBeCloseTo(before);
    expect(scroll.isFollowing()).toBe(false);
  });

  it("holds it without touching the scroll offset under a finger or its momentum", () => {
    const { show } = setup(rows(60));
    scrollUp(1000);
    layout.writes.length = 0;
    const reading = layout.row("r44");
    const before = layout.topOf(reading);
    // Still moving: the last scroll was this very frame.
    show([...rows(60), row("reply")]);
    layout.rowHeights.set("reply", 700);
    layout.frame();
    expect(layout.topOf(reading)).toBeCloseTo(before);
    expect(layout.writes).toEqual([]);

    // At rest, the end of the transcript is in reach again; nothing moves.
    comeToRest();
    expect(layout.topOf(reading)).toBeCloseTo(before);
    expect(layout.writes).toHaveLength(1);
    layout.scroll(10_000);
    expect(layout.topOf(layout.row("reply"))).toBe(600 - 40 - 700);
  });

  it("writes no offset under momentum, however long the rows it brings take to mount", () => {
    const { scroll } = setup(rows(300, "r", LONG));
    act(() => void scroll.showRow({ key: "r200", at: 24 }));
    layout.run(4);
    comeToRest();
    const touched = layout.row("r200") ?? layout.scroller;
    fireEvent.touchStart(touched, { touches: [{ identifier: 1, target: touched }] });
    layout.scroll(60);
    fireEvent.touchEnd(touched, { touches: [] });
    layout.writes.length = 0;
    for (let frame = 0; frame < 12; frame += 1) {
      layout.scroll(80);
      layout.drift(10);
      act(() => announceTabMove(document.body));
      // The main thread is held longer than a rest takes to be told.
      act(() => vi.advanceTimersByTime(150));
    }
    expect(layout.writes).toEqual([]);
  });

  it("stops at the last row when those on the way prove shorter than estimated", () => {
    const { scroll } = setup(rows(300, "r", LONG));
    act(() => void scroll.showRow({ key: "r200", at: 24 }));
    layout.run(4);
    comeToRest();
    for (let step = 0; step < 400 && layout.offset < 0; step += 1) layout.scroll(200);
    expect(bottomOf("r299")).toBe(LAST_ROW_BOTTOM);
    expect(scroll.isFollowing()).toBe(true);
    comeToRest();
    layout.run(3);
    expect(bottomOf("r299")).toBe(LAST_ROW_BOTTOM);
  });

  it.each([
    ["the working cursor goes", 60, () => (layout.footer = 12)],
    ["a card folds", 600, () => layout.rowHeights.set("r49", 140)],
  ])("does not follow the end again because %s below them", (_name, distance, shorten) => {
    layout.rowHeights.set("r49", 700);
    const { scroll, show } = setup(rows(50));
    scrollUp(distance);
    comeToRest();
    const reading = layout.row("r48");
    const before = layout.topOf(reading);
    shorten();
    layout.run(12);
    comeToRest();
    expect(-layout.offset).toBeLessThan(56);
    expect(layout.topOf(reading)).toBeCloseTo(before);
    show([...rows(50), row("reply")]);
    expect(layout.topOf(reading)).toBeCloseTo(before);
    expect(scroll.isFollowing()).toBe(false);
  });

  it("moves nothing, and writes nothing, when rows above load or change height", () => {
    const { show } = setup(rows(60));
    scrollUp(1000);
    comeToRest();
    layout.writes.length = 0;
    const reading = layout.row("r44");
    const before = layout.topOf(reading);
    layout.rowHeights.set("r40", 1500);
    layout.frame();
    show([...rows(100, "older"), ...rows(60)]);
    expect(layout.topOf(reading)).toBe(before);
    expect(layout.writes).toEqual([]);
  });

  it("holds their line when a page of history lands below it, however long", () => {
    const early = rows(40);
    const { show } = setup([...early, GAP, ...rows(40, "late")]);
    scrollUp(4600);
    comeToRest();
    const reading = layout.row("r32");
    const before = layout.topOf(reading);
    show([...early, ...rows(200, "page"), GAP, ...rows(40, "late")]);
    expect(layout.row("r32")).toBe(reading);
    expect(layout.topOf(reading)).toBeCloseTo(before);
  });

  it("holds it when that page lands while rows are still being mounted", () => {
    const [early, late] = [rows(200, "r", LONG), rows(10, "late")];
    const { scroll, show } = setup([...early, GAP, ...late]);
    act(() => void scroll.showRow({ key: "r150", at: 24 }));
    comeToRest();
    layout.run(12);
    // Faster than rows are mounted ahead: the next step of it is due.
    for (const px of [-1, -200, -300, -400]) layout.scroll(px);
    const reading = layout.row("r143");
    const before = layout.topOf(reading);
    show([...early, ...rows(200, "page"), GAP, ...late]);
    expect(layout.row("r143")).toBe(reading);
    expect(layout.topOf(reading)).toBeCloseTo(before);
  });

  it("holds the paragraph being read when an image loads higher up in the same reply", () => {
    const heights = { image: 30 };
    const long = (item: DisplayItem) =>
      item.key === "r1" ? (
        <div>
          <img alt="" data-test-height={heights.image} />
          <p data-test-height={2000}>first</p>
          <p data-test-height={300}>second</p>
          <p data-test-height={900}>third</p>
        </div>
      ) : (
        <p>{item.key}</p>
      );
    setup(rows(3), long);
    scrollUp(1000);
    comeToRest();
    const [image, , second] = layout.row("r1")?.querySelectorAll("[data-test-height]") ?? [];
    const before = layout.topOf(second as HTMLElement);
    image.setAttribute("data-test-height", "800");
    layout.frame();
    expect(layout.topOf(second as HTMLElement)).toBe(before);
  });

  it("holds the next line when the one being read is replaced, then something above grows", () => {
    const reply = () => (
      <div>
        <img alt="" data-test-height={30} />
        <p data-test-height={2000}>first</p>
        <p data-test-height={300}>second</p>
        <p data-test-height={900}>third</p>
      </div>
    );
    setup(rows(3), (item) => (item.key === "r1" ? reply() : <p>{item.key}</p>));
    scrollUp(1000);
    comeToRest();
    const part = (index: number): HTMLElement => {
      const parts = layout.row("r1")?.querySelectorAll<HTMLElement>("[data-test-height]") ?? [];
      return parts[index];
    };
    // Highlighted code, a paragraph streamed again: the same height, another element.
    part(2).replaceWith(part(2).cloneNode(true));
    layout.rowHeights.set("r2", 140);
    layout.frame();
    const before = layout.topOf(part(2));
    part(0).setAttribute("data-test-height", "800");
    layout.frame();
    expect(layout.topOf(part(2))).toBeCloseTo(before);
  });

  it.each([
    ["the working cursor goes", () => (layout.footer = 12)],
    ["a card below folds", () => layout.rowHeights.set("r4", 100)],
    ["the view gets taller", () => (layout.view = 600)],
  ])("moves nothing at the very top when %s, leaving less to scroll", (_name, shorten) => {
    layout.view = 300;
    layout.rowHeights.set("r4", 300);
    setup(rows(10));
    layout.scroll(-10_000);
    comeToRest();
    layout.run(5);
    expect(layout.topOf(layout.row("r0"))).toBe(0);
    shorten();
    layout.frame();
    expect(layout.topOf(layout.row("r0"))).toBe(0);
    comeToRest();
    layout.run(5);
    expect(layout.topOf(layout.row("r0"))).toBe(0);
    layout.scroll(50);
    expect(layout.topOf(layout.row("r0"))).toBe(-50);
  });

  it("follows the wheel down from there, though rows proved shorter on the way up", () => {
    setup(rows(60, "r", LONG));
    for (let step = 0; step < 100 && !layout.row("r0"); step += 1) layout.scroll(-700);
    const before = layout.topOf(layout.row("r0"));
    layout.scroll(30);
    expect(layout.topOf(layout.row("r0"))).toBeCloseTo(before - 30);
  });

  it("follows it in the very frame there gets less to scroll", () => {
    setup(rows(10));
    layout.scroll(-10_000);
    comeToRest();
    layout.footer = 12;
    layout.scroll(60);
    expect(layout.topOf(layout.row("r0"))).toBeLessThanOrEqual(-32);
  });

  it("moves nothing there either when a layout read brings the offset back first", () => {
    setup(rows(10));
    layout.scroll(-10_000);
    comeToRest();
    layout.footer = 12;
    expect(layout.scroller.scrollTop).toBe(-(1012 - 600));
    layout.run(5);
    expect(layout.topOf(layout.row("r0"))).toBe(0);
  });

  it.each([
    ["the same size", 0],
    ["another size", 40],
  ])("holds it when the transcript moves to a pane of %s, its offset lost", (_name, shorter) => {
    setup(rows(60));
    scrollUp(1000);
    comeToRest();
    const reading = layout.row("r47");
    const before = layout.topOf(reading);
    layout.moveScroller(shorter);
    act(() => announceTabMove(document.body));
    expect(layout.topOf(reading)).toBeCloseTo(before);
  });

  it("holds it when the transcript moves to another pane before the scroll is over", () => {
    setup(rows(60));
    scrollUp(1000);
    const reading = layout.row("r47");
    const before = layout.topOf(reading);
    layout.moveScroller();
    act(() => announceTabMove(document.body));
    expect(layout.topOf(reading)).toBeCloseTo(before);
    comeToRest();
    layout.run(3);
    expect(layout.topOf(reading)).toBeCloseTo(before);
  });

  it("holds it when its tab is hidden while rows are still being mounted", () => {
    setup(rows(300, "r", LONG));
    scrollUp(1000);
    layout.scroll(-560);
    const reading = layout.row("r282");
    const before = layout.topOf(reading);
    layout.hidden = true;
    layout.run(3);
    layout.hidden = false;
    layout.run(12);
    comeToRest();
    expect(layout.topOf(reading)).toBeCloseTo(before);
  });

  it("holds it when its tab is hidden before the scroll is over", () => {
    const { show } = setup(rows(60));
    scrollUp(1000);
    // Owed: the scroll is not over, the offset cannot be written yet.
    show([...rows(60), row("reply")]);
    const reading = layout.row("r47");
    const before = layout.topOf(reading);
    layout.hidden = true;
    layout.frame();
    comeToRest();
    layout.hidden = false;
    layout.run(3);
    expect(layout.topOf(reading)).toBeCloseTo(before);
    layout.scroll(10_000);
    layout.run(3);
    expect(bottomOf("reply")).toBe(LAST_ROW_BOTTOM);
  });

  it("keeps the top of the view in place when the view itself changes height", () => {
    setup(rows(60));
    scrollUp(1000);
    comeToRest();
    const reading = layout.row("r47");
    const before = layout.topOf(reading);
    layout.view = 350;
    layout.frame();
    expect(layout.topOf(reading)).toBeCloseTo(before);
  });
});

describe("TranscriptList when something is unfolded", () => {
  function clickToggle(key: string): HTMLElement {
    const toggle = layout.row(key);
    if (!toggle) throw new Error("the row is not mounted");
    toggle.setAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    return toggle;
  }

  it("keeps the clicked row under the pointer at the bottom, and lets go of the bottom", () => {
    const { scroll } = setup(rows(50));
    const before = layout.topOf(layout.row("r48"));
    const toggle = clickToggle("r48");
    layout.rowHeights.set("r48", 500);
    layout.frame();
    expect(layout.topOf(toggle)).toBeCloseTo(before);
    expect(scroll.isFollowing()).toBe(false);
  });

  it("keeps it there when the output was still gliding into view", () => {
    setup(rows(50), renderItem, () => true);
    layout.rowHeights.set("r49", 160);
    layout.frame();
    const before = layout.topOf(layout.row("r48"));
    const toggle = clickToggle("r48");
    layout.rowHeights.set("r48", 400);
    for (let frame = 0; frame < 5; frame += 1) {
      layout.frame();
      expect(Math.abs(layout.topOf(toggle) - before)).toBeLessThanOrEqual(1);
    }
  });

  it("keeps it there while rows are still being mounted at the end", () => {
    const { scroll } = setup(rows(80), renderItem, () => true);
    act(() => scroll.scrollToEnd());
    layout.footer = 41;
    layout.frame();
    const before = layout.topOf(layout.row("r78"));
    const toggle = clickToggle("r78");
    layout.rowHeights.set("r78", 350);
    layout.run(5);
    expect(layout.topOf(toggle)).toBeCloseTo(before);
    expect(scroll.isFollowing()).toBe(false);
  });

  it("does not slide while it unfolds, a fraction of a pixel at a time", () => {
    setup(rows(50));
    const before = layout.topOf(layout.row("r48"));
    const toggle = clickToggle("r48");
    for (let height = 100.4; height < 116; height += 0.4) {
      layout.rowHeights.set("r48", height);
      layout.frame();
    }
    expect(Math.abs(layout.topOf(toggle) - before)).toBeLessThanOrEqual(0.5);
  });

  it("says once that it lets go of the bottom, however long the unfolding", () => {
    const { scroll } = setup(rows(50));
    const onFollowing = vi.fn();
    scroll.subscribeFollowing(onFollowing);
    clickToggle("r48");
    for (let height = 120; height <= 600; height += 40) {
      layout.rowHeights.set("r48", height);
      layout.frame();
    }
    expect(onFollowing).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a click", (element: HTMLElement) => fireEvent.click(element)],
    ["a key", (element: HTMLElement) => fireEvent.keyDown(element, { key: "Enter" })],
    ["a press", (element: HTMLElement) => fireEvent.pointerDown(element)],
  ])("holds the row %s asked more of, however late it lands", (_name, act_) => {
    const { scroll } = setup(rows(50));
    const asked = layout.row("r48");
    if (!asked) throw new Error("the row is not mounted");
    const before = layout.topOf(asked);
    act_(asked);
    act(() => vi.advanceTimersByTime(5000));
    layout.frame();
    // The component says so as it draws what was loading ("Show all").
    suppressAutoScrollPin();
    layout.rowHeights.set("r48", 40_000);
    layout.frame();
    expect(layout.topOf(asked)).toBeCloseTo(before);
    expect(scroll.isFollowing()).toBe(false);
  });

  /** Presses a row, does `then` beside the transcript, and has a change announced later. */
  function changeAfter(then: (outside: HTMLElement) => void): TranscriptScroll {
    const { scroll } = setup(rows(50));
    fireEvent.click(layout.row("r48") ?? layout.scroller);
    const outside = document.body.appendChild(document.createElement("div"));
    outside.innerHTML = "<button>Unfold</button><textarea></textarea>";
    then(outside);
    outside.remove();
    act(() => vi.advanceTimersByTime(5000));
    layout.frame();
    suppressAutoScrollPin();
    layout.rowHeights.set("r49", 130);
    layout.frame();
    return scroll;
  }

  it("keeps following when the change was asked for in another pane", () => {
    const scroll = changeAfter((outside) => {
      fireEvent.click(outside.querySelector("button") ?? outside);
    });
    expect(scroll.isFollowing()).toBe(true);
    expect(bottomOf("r49")).toBe(LAST_ROW_BOTTOM);
  });

  it("still waits for what was asked for when the reader goes on writing meanwhile", () => {
    const scroll = changeAfter((outside) => {
      const composer = outside.querySelector("textarea") ?? outside;
      fireEvent.click(composer);
      fireEvent.keyDown(composer, { key: "a" });
    });
    expect(scroll.isFollowing()).toBe(false);
  });

  it("keeps following when a menu is opened from a row", () => {
    const { scroll, show } = setup(rows(50));
    layout.row("r48")?.setAttribute("aria-haspopup", "menu");
    clickToggle("r48");
    show([...rows(50), row("reply")]);
    expect(bottomOf("reply")).toBe(LAST_ROW_BOTTOM);
    expect(scroll.isFollowing()).toBe(true);
  });

  it("keeps following after a click that unfolds nothing", () => {
    const { scroll, show } = setup(rows(50));
    fireEvent.click(layout.row("r48") ?? layout.scroller);
    show([...rows(50), row("reply")]);
    expect(layout.topOf(layout.row("reply"))).toBe(600 - 40 - 100);
    expect(scroll.isFollowing()).toBe(true);
  });
});

describe("TranscriptList jumps", () => {
  it("cuts to a far row, right where it was asked, whatever the rows around it measure", () => {
    const items = rows(800);
    // Never mounted yet: the list only has its estimates to aim with.
    for (const { key } of items) layout.rowHeights.set(key, 60 + (Number(key.slice(1)) % 7) * 90);
    const { scroll } = setup(items);
    const onArrive = vi.fn();
    act(() => {
      expect(scroll.showRow({ key: "r300", at: 24, onArrive })).toBe("cut");
    });
    expect(layout.topOf(layout.row("r300"))).toBeCloseTo(24);
    expect(onArrive).toHaveBeenCalledTimes(1);
    expect(scroll.isFollowing()).toBe(false);
  });

  it("keeps the row there while what is around it loads", () => {
    const { scroll } = setup(rows(800));
    act(() => void scroll.showRow({ key: "r300", at: 24 }));
    layout.run(4);
    layout.rowHeights.set("r299", 700);
    layout.rowHeights.set("r301", 900);
    layout.frame();
    expect(layout.topOf(layout.row("r300"))).toBeCloseTo(24);
  });

  it("keeps the row there when history lands below it while rows are still being mounted", () => {
    const [early, late] = [rows(40), rows(10, "late")];
    const { scroll, show } = setup([...early, GAP, ...late]);
    act(() => void scroll.showRow({ key: "r20", at: 24 }));
    // Taller than their estimates tell, and committed before the next frame.
    for (let index = 0; index < 200; index += 1) layout.rowHeights.set(`page${index}`, 700);
    show([...early.slice(0, 22), ...rows(200, "page"), GAP, ...late]);
    layout.run(12);
    expect(layout.topOf(layout.row("r20"))).toBeCloseTo(24);
  });

  it("keeps the row there when history lands between it and what was read before the jump", () => {
    const [early, late] = [rows(20), rows(6, "late")];
    const { scroll, show } = setup([...early, GAP, ...late]);
    act(() => void scroll.showRow({ key: "r19", at: 24 }));
    layout.run(2);
    // Where the reader was, still on screen: it goes away with the history landing above it.
    expect(layout.topOf(layout.row("late0"))).toBeLessThan(300);
    for (let page = 1; page <= 6; page += 1) {
      show([...early, ...rows(page * 40, "page"), GAP, ...late]);
      act(() => vi.advanceTimersByTime(400));
    }
    layout.run(6);
    expect(layout.topOf(layout.row("r19"))).toBeCloseTo(24);
  });

  it("glides to a near row, and arrives when the scroll is over", () => {
    const { scroll } = setup(rows(60));
    const scrollTo = vi.fn();
    layout.scroller.scrollTo = scrollTo;
    const onArrive = vi.fn();
    act(() => {
      expect(scroll.showRow({ key: "r50", at: 24, smooth: true, onArrive })).toBe("glide");
    });
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: "smooth" }));
    expect(onArrive).not.toHaveBeenCalled();
    layout.scroll(layout.topOf(layout.row("r50")) - 24);
    comeToRest();
    expect(onArrive).toHaveBeenCalledTimes(1);
    expect(layout.topOf(layout.row("r50"))).toBeCloseTo(24);
  });

  it("gives up a glide the reader scrolls out of from beside the transcript", () => {
    const { scroll } = setup(rows(60));
    const onArrive = vi.fn();
    act(() => void scroll.showRow({ key: "r50", at: 24, smooth: true, onArrive }));
    layout.frame();
    act(() => scroll.scrollBy(-120));
    const { offset } = layout;
    comeToRest();
    layout.run(12);
    expect(layout.offset).toBe(offset);
    expect(onArrive).not.toHaveBeenCalled();
  });

  it.each([
    ["far", "r100", 24],
    ["near", "r290", 0],
  ])("waits for its tab to be shown to go to a %s row", (_name, key, at) => {
    const { scroll, show } = setup(rows(300));
    const onArrive = vi.fn();
    layout.hidden = true;
    layout.frame();
    act(() => void scroll.showRow({ key, at, smooth: true, onArrive }));
    show([...rows(300), row("reply")]);
    expect(onArrive).not.toHaveBeenCalled();
    layout.hidden = false;
    layout.run(10);
    expect(layout.topOf(layout.row(key))).toBeCloseTo(at);
    expect(onArrive).toHaveBeenCalledTimes(1);
    expect(scroll.isFollowing()).toBe(false);
  });

  it("says when there is no such row", () => {
    const { scroll } = setup(rows(5));
    expect(scroll.showRow({ key: "gone", at: 0 })).toBeNull();
  });

  it("goes back to the end, and follows it again", () => {
    const { scroll } = setup(rows(800));
    act(() => void scroll.showRow({ key: "r10", at: 24 }));
    layout.run(4);
    act(() => scroll.scrollToEnd());
    layout.run(4);
    expect(layout.topOf(layout.row("r799"))).toBe(600 - 40 - 100);
    expect(scroll.isFollowing()).toBe(true);
  });

  it("goes back to the end from a tab that is not shown", () => {
    const { scroll } = setup(rows(800));
    act(() => void scroll.showRow({ key: "r10", at: 24 }));
    layout.run(4);
    layout.hidden = true;
    layout.frame();
    act(() => scroll.scrollToEnd());
    layout.run(2);
    layout.hidden = false;
    layout.run(6);
    expect(bottomOf("r799")).toBe(LAST_ROW_BOTTOM);
    expect(scroll.isFollowing()).toBe(true);
  });
});

describe("TranscriptList with history left to load", () => {
  it("shows nothing before the missing history until the reader goes there", () => {
    const { scroll, show } = setup([row("first"), GAP, ...rows(2)]);
    expect(mounted()).toEqual(["gap:1", "r0", "r1"]);
    // The page lands over the rows on screen, which do not move.
    const before = layout.topOf(layout.row("r1"));
    show([row("first"), GAP, ...rows(30, "page"), ...rows(2)]);
    expect(layout.topOf(layout.row("r1"))).toBe(before);
    scrollUp(3200);
    layout.run(10);
    expect(scroll.isFollowing()).toBe(false);
    expect(mounted()).toContain("first");
  });

  it("mounts what is before it as soon as the reader leaves the end", () => {
    setup([row("first"), GAP, ...rows(8)]);
    expect(mounted()).not.toContain("first");
    layout.scroll(-20);
    layout.run(6);
    expect(mounted()).toContain("first");
  });

  it("hangs its rows from the bottom, where a short whole conversation starts at the top", () => {
    setup([row("first"), GAP, ...rows(2)]);
    const content = layout.scroller.firstElementChild;
    expect(content).not.toHaveClass("transcript-content-from-top");
  });

  it("starts a whole conversation at the top", () => {
    setup(rows(2));
    expect(layout.scroller.firstElementChild).toHaveClass("transcript-content-from-top");
  });
});
