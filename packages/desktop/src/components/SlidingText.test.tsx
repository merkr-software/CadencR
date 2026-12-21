import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SlidingText } from "./SlidingText";

describe("SlidingText", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("measures when the observer reports, never while mounting", () => {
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
    // Reading it forces the browser to lay the whole page out.
    const scrollWidth = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);

    render(<SlidingText text="A long conversation title" />);
    expect(scrollWidth).not.toHaveBeenCalled();
    // The browser reports once for each element observed.
    expect(observe).toHaveBeenCalledTimes(1);

    act(() => report());
    expect(screen.getByText("A long conversation title").style.animation).toContain("slide-text");
  });
});
