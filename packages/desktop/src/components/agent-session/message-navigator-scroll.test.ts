// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { focusLineOffset, forwardWheel } from "./message-navigator-scroll";

function scroller(scrollTop: number, scrollHeight: number, clientHeight: number): HTMLElement {
  const element = document.createElement("div");
  Object.defineProperties(element, {
    scrollTop: { value: scrollTop, writable: true },
    scrollHeight: { value: scrollHeight },
    clientHeight: { value: clientHeight },
  });
  return element;
}

describe("focusLineOffset", () => {
  it("reads at the top probe while more than a viewport is left below", () => {
    expect(focusLineOffset(scroller(0, 5000, 600), 28, 41)).toBe(28);
    expect(focusLineOffset(scroller(3800, 5000, 600), 28, 41)).toBe(28);
  });

  it("slides down to the last row as the bottom nears, so the last turn is lit there", () => {
    // At the bottom: the line sits on the last row above the footer's gap.
    expect(focusLineOffset(scroller(4400, 5000, 600), 28, 41)).toBe(559);
    // Half a viewport left: halfway between the probe and that line.
    expect(focusLineOffset(scroller(4100, 5000, 600), 28, 41)).toBeCloseTo(293.5);
  });

  it("stays on the probe for a viewport not laid out yet", () => {
    expect(focusLineOffset(scroller(0, 0, 0), 28, 41)).toBe(28);
  });
});

describe("forwardWheel", () => {
  function wheelTarget(clientHeight = 600) {
    const element = scroller(1000, 5000, clientHeight);
    const heard = vi.fn();
    element.addEventListener("wheel", heard);
    return { element, heard };
  }

  it("lets the transcript hear the wheel, then scrolls it by the same pixels", () => {
    const { element, heard } = wheelTarget();
    expect(forwardWheel(element, new WheelEvent("wheel", { deltaY: -120 }))).toBe(true);
    expect(heard).toHaveBeenCalledWith(expect.objectContaining({ deltaY: -120 }));
    expect(element.scrollTop).toBe(880);
  });

  it("turns lines and pages into pixels", () => {
    const { element } = wheelTarget(600);
    forwardWheel(element, new WheelEvent("wheel", { deltaY: 3, deltaMode: 1 }));
    expect(element.scrollTop).toBe(1048);
    forwardWheel(element, new WheelEvent("wheel", { deltaY: 1, deltaMode: 2 }));
    expect(element.scrollTop).toBe(1648);
  });

  it("leaves a pinch to the page's zoom", () => {
    const { element, heard } = wheelTarget();
    const pinch = new WheelEvent("wheel", { deltaY: 10 });
    // happy-dom drops a WheelEvent's modifier keys from its init.
    Object.defineProperty(pinch, "ctrlKey", { value: true });
    expect(forwardWheel(element, pinch)).toBe(false);
    expect(heard).not.toHaveBeenCalled();
    expect(element.scrollTop).toBe(1000);
  });
});
