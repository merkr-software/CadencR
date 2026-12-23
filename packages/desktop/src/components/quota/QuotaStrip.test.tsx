import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@/test-utils";
import { QuotaStrip } from "./QuotaStrip";

let onResize: (() => void) | undefined;

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly targets = new Set<Element>();
      constructor(callback: (entries: { target: Element }[]) => void) {
        onResize = () => callback([...this.targets].map((target) => ({ target })));
      }
      observe(target: Element): void {
        this.targets.add(target);
      }
      unobserve(target: Element): void {
        this.targets.delete(target);
      }
      disconnect(): void {
        this.targets.clear();
      }
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

function renderStrip(contentWidth: number) {
  const { container } = render(
    <QuotaStrip label="Plan limits">
      <li>80%</li>
    </QuotaStrip>,
  );
  const scroller = screen.getByRole("list", { name: "Plan limits" }).parentElement as HTMLElement;
  Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 240 });
  Object.defineProperty(scroller, "scrollWidth", { configurable: true, value: contentWidth });
  const scrollBy = vi.fn();
  scroller.scrollBy = scrollBy as typeof scroller.scrollBy;
  act(() => onResize?.());
  const arrow = (side: "left" | "right") =>
    container.querySelector<HTMLElement>(`[data-quota-scroll="${side}"]`) as HTMLElement;
  const shown = () =>
    (["left", "right"] as const).filter((side) => arrow(side).dataset.shown === "true");
  const scrollTo = (left: number) => {
    scroller.scrollLeft = left;
    fireEvent.scroll(scroller);
  };
  return { arrow, shown, scrollBy, scrollTo };
}

describe("QuotaStrip", () => {
  it("has no arrow while everything fits", () => {
    expect(renderStrip(240).shown()).toEqual([]);
  });

  it("shows an arrow only on the sides that hide something", () => {
    const { shown, scrollTo } = renderStrip(400);
    expect(shown()).toEqual(["right"]);
    scrollTo(80);
    expect(shown()).toEqual(["left", "right"]);
    scrollTo(160);
    expect(shown()).toEqual(["left"]);
  });

  it("moves towards the arrow that is clicked", () => {
    const { arrow, scrollBy, scrollTo } = renderStrip(400);
    scrollTo(80);
    fireEvent.click(arrow("right"));
    expect(scrollBy).toHaveBeenLastCalledWith({ left: 180 });
    fireEvent.click(arrow("left"));
    expect(scrollBy).toHaveBeenLastCalledWith({ left: -180 });
  });
});
