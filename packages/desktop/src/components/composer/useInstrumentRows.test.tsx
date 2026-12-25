import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { announceTabMove } from "@/components/feature-layout/tab-moves";
import { act, render, screen } from "@/test-utils";
import { INSTRUMENT_SLOTS } from "./instrument-layout";
import { useInstrumentRows } from "./useInstrumentRows";

/** Width of the card; every instrument takes 60 px. */
let cardWidth = 0;

beforeEach(() => {
  // Never delivers: what shows is what the mounting commit decided.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const width = this.hasAttribute("data-composer-slot") ? 60 : cardWidth;
    return new DOMRect(0, 0, width, 36);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function Card() {
  const { split, place, rowRef, zones } = useInstrumentRows();
  return (
    <div data-testid="card" data-split={split}>
      <div ref={zones.topLeft} />
      <div ref={zones.topRight} />
      <div ref={rowRef} style={{ paddingLeft: 0, paddingRight: 0 }}>
        <div ref={zones.bottomLeft} />
        <div ref={zones.bottomRight} />
      </div>
      {INSTRUMENT_SLOTS.map((slot) => place(slot, <button key={slot}>{slot}</button>))}
    </div>
  );
}

describe("useInstrumentRows", () => {
  it("opens a narrow card on its two rows, without a frame on one", () => {
    cardWidth = 380;
    render(<Card />);
    expect(screen.getByTestId("card")).toHaveAttribute("data-split", "true");
  });

  it("opens on them in a split layout too, where its pane gives it a width after it mounts", () => {
    cardWidth = 0;
    render(<Card />);
    expect(screen.getByTestId("card")).toHaveAttribute("data-split", "false");
    cardWidth = 380;
    act(() => announceTabMove(document.body));
    expect(screen.getByTestId("card")).toHaveAttribute("data-split", "true");
  });

  it("keeps a wide card on one row", () => {
    cardWidth = 1200;
    render(<Card />);
    expect(screen.getByTestId("card")).toHaveAttribute("data-split", "false");
  });
});
