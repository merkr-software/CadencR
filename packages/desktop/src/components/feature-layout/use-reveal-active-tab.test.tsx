import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useRevealActiveTab } from "./use-reveal-active-tab";

/** A 100px strip with two 80px tabs, the second one past the visible edge. */
function strip(): HTMLDivElement {
  const list = document.createElement("div");
  list.innerHTML = `<div><button data-feature-tab-kind="agent"></button></div>
    <div><button data-feature-tab-kind="git"></button></div>`;
  Object.defineProperty(list, "scrollWidth", { value: 160 });
  Object.defineProperty(list, "clientWidth", { value: 100 });
  list.getBoundingClientRect = () => new DOMRect(0, 0, 100, 30);
  Array.from(list.children).forEach((tab, index) => {
    tab.getBoundingClientRect = () => new DOMRect(index * 80, 0, 80, 30);
  });
  return list;
}

describe("useRevealActiveTab", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("scrolls the active tab into view when the observer reports, never while mounting", () => {
    let report: () => void = () => undefined;
    const observe = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          report = callback;
        }
        observe = observe;
        disconnect = vi.fn();
      },
    );
    const list = strip();
    renderHook(() => useRevealActiveTab({ current: list }, "git", 2));
    expect(observe).toHaveBeenCalledTimes(2);
    expect(list.scrollLeft).toBe(0);

    act(() => report());
    expect(list.scrollLeft).toBe(60);
  });
});
