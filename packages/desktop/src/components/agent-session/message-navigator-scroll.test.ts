// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { TranscriptScroll } from "@/components/transcript-list/transcript-scroll";
import { focusLineOffset, forwardWheel } from "./message-navigator-scroll";

/** A transcript scrolled `fromEnd` px above its end, where its offset is 0. */
function scroller(fromEnd: number, clientHeight: number): HTMLElement {
  const element = document.createElement("div");
  element.dataset.transcriptScroller = "";
  Object.defineProperties(element, {
    scrollTop: { value: -fromEnd, writable: true },
    clientHeight: { value: clientHeight },
  });
  return element;
}

describe("focusLineOffset", () => {
  it("reads at the top probe while more than a viewport is left below", () => {
    expect(focusLineOffset(scroller(4400, 600), 28, 41)).toBe(28);
    expect(focusLineOffset(scroller(600, 600), 28, 41)).toBe(28);
  });

  it("slides down to the last row as the bottom nears, so the last turn is lit there", () => {
    // At the bottom: the line sits on the last row above the footer's gap.
    expect(focusLineOffset(scroller(0, 600), 28, 41)).toBe(559);
    // Half a viewport left: halfway between the probe and that line.
    expect(focusLineOffset(scroller(300, 600), 28, 41)).toBeCloseTo(293.5);
  });

  it("stays on the probe for a viewport not laid out yet", () => {
    expect(focusLineOffset(scroller(0, 0), 28, 41)).toBe(28);
  });
});

describe("forwardWheel", () => {
  function wheelTarget() {
    const transcript = new TranscriptScroll();
    vi.spyOn(transcript, "scroller", "get").mockReturnValue(scroller(1000, 600));
    return { transcript, scrollBy: vi.spyOn(transcript, "scrollBy") };
  }

  it("scrolls the transcript by the same pixels", () => {
    const { transcript, scrollBy } = wheelTarget();
    expect(forwardWheel(transcript, new WheelEvent("wheel", { deltaY: -120 }))).toBe(true);
    expect(scrollBy).toHaveBeenCalledWith(-120);
  });

  it("turns lines and pages into pixels", () => {
    const { transcript, scrollBy } = wheelTarget();
    forwardWheel(transcript, new WheelEvent("wheel", { deltaY: 3, deltaMode: 1 }));
    expect(scrollBy).toHaveBeenLastCalledWith(48);
    forwardWheel(transcript, new WheelEvent("wheel", { deltaY: 1, deltaMode: 2 }));
    expect(scrollBy).toHaveBeenLastCalledWith(600);
  });

  it("leaves a pinch to the page's zoom", () => {
    const { transcript, scrollBy } = wheelTarget();
    const pinch = new WheelEvent("wheel", { deltaY: 10 });
    // happy-dom drops a WheelEvent's modifier keys from its init.
    Object.defineProperty(pinch, "ctrlKey", { value: true });
    expect(forwardWheel(transcript, pinch)).toBe(false);
    expect(scrollBy).not.toHaveBeenCalled();
  });
});
