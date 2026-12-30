import { beforeEach, describe, expect, it, vi } from "vitest";
import { createEvent, fireEvent, render, screen } from "@/test-utils";
import { MobileDrawer } from "./MobileDrawer";

const platform = vi.hoisted(() => ({ ios: true }));
vi.mock("@/lib/is-ios", () => ({ isIos: () => platform.ios }));
beforeEach(() => {
  platform.ios = true;
});

describe("MobileDrawer", () => {
  it("dismisses via the backdrop", async () => {
    const onClose = vi.fn();
    const { user } = render(
      <MobileDrawer collapsed={false} onClose={onClose} closeLabel="Close menu">
        <div>drawer body</div>
      </MobileDrawer>,
    );

    await user.click(screen.getByRole("button", { name: "Close menu" }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("slides the panel off-canvas and disables the backdrop when collapsed", () => {
    const { rerender } = render(
      <MobileDrawer collapsed={false} onClose={vi.fn()} closeLabel="Close menu">
        <div data-testid="body">drawer body</div>
      </MobileDrawer>,
    );

    const panel = screen.getByTestId("body").parentElement as HTMLElement;
    const backdrop = screen.getByRole("button", { name: "Close menu" });
    expect(panel.className).toContain("translate-x-0");
    expect(panel).not.toHaveAttribute("inert");
    expect(backdrop.className).toContain("opacity-100");

    rerender(
      <MobileDrawer collapsed onClose={vi.fn()} closeLabel="Close menu">
        <div data-testid="body">drawer body</div>
      </MobileDrawer>,
    );

    expect(panel.className).toContain("-translate-x-full");
    expect(panel).toHaveAttribute("inert");
    expect(backdrop.className).toContain("pointer-events-none");
  });

  it("covers the phone as a page, or leaves part of it as a panel", () => {
    const body = <div data-testid="body">drawer body</div>;
    const { rerender } = render(
      <MobileDrawer collapsed={false} size="full" onClose={vi.fn()} closeLabel="Close menu">
        {body}
      </MobileDrawer>,
    );
    const panel = screen.getByTestId("body").parentElement as HTMLElement;
    expect(panel).toHaveClass("w-full");

    rerender(
      <MobileDrawer collapsed={false} onClose={vi.fn()} closeLabel="Close menu">
        {body}
      </MobileDrawer>,
    );
    expect(panel).toHaveClass("w-[85vw]");
  });

  describe("swipe gestures", () => {
    /** Returns, for each move, whether the browser was kept from acting on it. */
    function swipe(el: Element, points: Array<[number, number]>, heldMs = 0): boolean[] {
      const touches = ([clientX, clientY]: [number, number]) => ({
        touches: [{ clientX, clientY }],
      });
      const [start, ...moves] = points;
      const down = createEvent.touchStart(el, touches(start!));
      fireEvent(el, down);
      const prevented = moves.map((point) => {
        const move = createEvent.touchMove(el, touches(point));
        Object.defineProperty(move, "timeStamp", { value: down.timeStamp + heldMs });
        return !fireEvent(el, move);
      });
      fireEvent.touchEnd(el, { touches: [] });
      return prevented;
    }

    function edgeStrip(): HTMLElement {
      return document.querySelector("[data-drawer-edge-swipe]") as HTMLElement;
    }

    function panel(): HTMLElement {
      return document.querySelector("[data-drawer-panel]") as HTMLElement;
    }

    /** The shell with a page, its drawer, and a sheet rendered outside it. */
    function renderShell(collapsed = true) {
      const onOpen = vi.fn();
      render(
        <>
          <div>
            <main data-testid="page">
              page
              <div data-slot="slider" data-testid="slider" />
            </main>
            <MobileDrawer
              collapsed={collapsed}
              onClose={vi.fn()}
              onOpen={onOpen}
              closeLabel="Close menu"
            >
              <div data-testid="body">drawer body</div>
            </MobileDrawer>
          </div>
          <div data-testid="sheet">sheet</div>
        </>,
      );
      return onOpen;
    }

    // iOS starts its own swipe-back up to 56px in, over whatever is there.
    it.each([4, 20, 40, 56])("opens on a swipe right from x=%i, kept from the browser", (x) => {
      const onOpen = renderShell();
      const prevented = swipe(screen.getByTestId("page"), [
        [x, 400],
        [x + 8, 401],
        [x + 30, 402],
        [x + 80, 404],
      ]);

      expect(onOpen).toHaveBeenCalledTimes(1);
      expect(prevented).toEqual([true, true, true]);
    });

    it("opens from the strip itself, wherever a side strip puts it", () => {
      const onOpen = renderShell();
      swipe(edgeStrip(), [
        [90, 400],
        [150, 402],
      ]);
      expect(onOpen).toHaveBeenCalledTimes(1);
    });

    it("opens on a diagonal swipe it has claimed, however far it drifts", () => {
      const onOpen = renderShell();
      const prevented = swipe(screen.getByTestId("page"), [
        [50, 400],
        [65, 411],
        [95, 432],
        [112, 444],
      ]);
      expect(onOpen).toHaveBeenCalledTimes(1);
      expect(prevented).toEqual([true, true, true]);
    });

    it.each([true, false])(
      "takes any drag on the strip, even off to a slow start (iOS: %s)",
      (ios) => {
        platform.ios = ios;
        const onOpen = renderShell();
        const prevented = swipe(
          edgeStrip(),
          [
            [8, 400],
            [12, 407],
            [108, 420],
          ],
          600,
        );
        expect(onOpen).toHaveBeenCalledTimes(1);
        expect(prevented).toEqual([ios, ios]);
      },
    );

    it("leaves a swipe right that starts further in to the page", () => {
      const onOpen = renderShell();
      const prevented = swipe(screen.getByTestId("page"), [
        [64, 400],
        [160, 402],
      ]);
      expect(onOpen).not.toHaveBeenCalled();
      expect(prevented).toEqual([false]);
    });

    it("lets a vertical scroll that starts in the zone go through", () => {
      const onOpen = renderShell();
      const prevented = swipe(screen.getByTestId("page"), [
        [20, 400],
        [22, 400],
        [24, 420],
        [90, 440],
      ]);
      expect(onOpen).not.toHaveBeenCalled();
      expect(prevented).toEqual([false, false, false]);
    });

    it("leaves a drag that follows a long press alone", () => {
      const onOpen = renderShell();
      const prevented = swipe(
        screen.getByTestId("page"),
        [
          [20, 400],
          [120, 400],
        ],
        600,
      );
      expect(onOpen).not.toHaveBeenCalled();
      expect(prevented).toEqual([false]);
    });

    it("opens nothing on a slider dragged from its start", () => {
      const onOpen = renderShell();
      const prevented = swipe(screen.getByTestId("slider"), [
        [30, 400],
        [130, 400],
      ]);
      expect(onOpen).not.toHaveBeenCalled();
      expect(prevented).toEqual([true]);
    });

    it("reads the strip alone off iOS, and never cancels a move there", () => {
      platform.ios = false;
      const onOpen = renderShell();
      const points: Array<[number, number]> = [
        [30, 400],
        [130, 400],
      ];
      expect(swipe(screen.getByTestId("page"), points)).toEqual([false]);
      expect(onOpen).not.toHaveBeenCalled();
      expect(swipe(edgeStrip(), points)).toEqual([false]);
      expect(onOpen).toHaveBeenCalledTimes(1);
    });

    it("opens nothing over a sheet, but still keeps the browser from going back", () => {
      const onOpen = renderShell();
      const prevented = swipe(screen.getByTestId("sheet"), [
        [20, 400],
        [120, 400],
      ]);
      expect(onOpen).not.toHaveBeenCalled();
      expect(prevented).toEqual([true]);
    });

    it("keeps the browser from going back while the drawer is open", () => {
      const onOpen = renderShell(false);
      const prevented = swipe(screen.getByTestId("body"), [
        [20, 400],
        [120, 400],
      ]);
      expect(onOpen).not.toHaveBeenCalled();
      expect(prevented).toEqual([true]);
    });

    it("closes on a swipe left across the panel", () => {
      const onClose = vi.fn();
      render(
        <MobileDrawer collapsed={false} onClose={onClose} onOpen={vi.fn()} closeLabel="Close menu">
          <div data-testid="body">drawer body</div>
        </MobileDrawer>,
      );

      swipe(panel(), [
        [280, 400],
        [200, 402],
        [140, 404],
      ]);

      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("ignores a vertical scroll that drifts sideways", () => {
      const onClose = vi.fn();
      render(
        <MobileDrawer collapsed={false} onClose={onClose} onOpen={vi.fn()} closeLabel="Close menu">
          <div data-testid="body">drawer body</div>
        </MobileDrawer>,
      );

      // dx clears the swipe threshold, but dy marks it as a scroll.
      swipe(panel(), [
        [280, 500],
        [240, 420],
        [200, 300],
      ]);

      expect(onClose).not.toHaveBeenCalled();
    });

    it("leaves the screen edge alone when no onOpen is given", () => {
      render(
        <MobileDrawer collapsed onClose={vi.fn()} closeLabel="Close file tree">
          <div>drawer body</div>
        </MobileDrawer>,
      );

      expect(edgeStrip()).toBeNull();
      const prevented = swipe(screen.getByText("drawer body"), [
        [4, 400],
        [120, 400],
      ]);
      expect(prevented).toEqual([false]);
    });
  });
});
