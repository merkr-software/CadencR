import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render } from "@/test-utils";
import { toast } from "sonner";
import { useToastAnchorStore } from "@/stores/toast-anchor-store";
import { Toaster } from "./sonner";

// Sonner adds a toast to the Toaster in a `setTimeout` but delivers a dismissal
// through two animation frames. Electron can run both frames before the timer,
// so these tests drive the two queues separately.
const layout = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => layout.phone }));

const frames = new Map<number, FrameRequestCallback>();
let nextFrame = 0;

function runFrame(): void {
  const due = [...frames.values()];
  frames.clear();
  act(() => {
    for (const callback of due) callback(performance.now());
  });
}

function runTimers(): void {
  act(() => {
    vi.runOnlyPendingTimers();
  });
}

function shownToasts(): string[] {
  return [...document.querySelectorAll("[data-sonner-toast]")].map((el) => el.textContent ?? "");
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    nextFrame += 1;
    frames.set(nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal("cancelAnimationFrame", (handle: number) => {
    frames.delete(handle);
  });
  render(<Toaster />);
});

afterEach(() => {
  layout.phone = false;
  toast.dismiss();
  act(() => useToastAnchorStore.setState({ anchor: null }));
  frames.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Toaster", () => {
  it("never shows a toast whose dismissal ran before its deferred add", () => {
    const id = toast.loading("Opening fast.ts…");
    toast.dismiss(id);
    runFrame();
    runFrame();
    runTimers();
    runTimers();

    expect(shownToasts()).toEqual([]);
  });

  it("removes a toast dismissed after it was shown", () => {
    const id = toast.loading("Opening slow.ts…");
    runTimers();
    expect(shownToasts()).toEqual(["Opening slow.ts…"]);

    toast.dismiss(id);
    runFrame();
    runFrame();
    runTimers();

    expect(shownToasts()).toEqual([]);
  });

  it("shows a toast created again under a dismissed id", () => {
    const id = toast.loading("Updating…");
    toast.dismiss(id);
    runFrame();
    runFrame();
    toast.success("Updated", { id });
    runTimers();

    expect(shownToasts()).toEqual(["Updated"]);
  });

  it("clears the phone's page header, and stacks above the list's footer when it is open", () => {
    layout.phone = true;
    // Another anchor renders the memoized toaster again with the phone layout.
    act(() => useToastAnchorStore.setState({ anchor: { bottom: 90, left: 20, width: 350 } }));
    toast.success("Archived");
    runTimers();
    const toaster = (): CSSStyleDeclaration =>
      document.querySelector<HTMLElement>("[data-sonner-toaster]")!.style;
    expect(toaster().getPropertyValue("--mobile-offset-bottom")).toBe("90px");
    expect(toaster().getPropertyValue("--mobile-offset-left")).toBe("20px");
    expect(toaster().getPropertyValue("--mobile-offset-right")).toBe("20px");

    act(() => useToastAnchorStore.setState({ anchor: null }));
    const top = "calc(env(safe-area-inset-top) + 52px)";
    expect(toaster().getPropertyValue("--mobile-offset-top")).toBe(top);
    expect(toaster().getPropertyValue("--offset-top")).toBe(top);
    layout.phone = false;
  });

  it("follows a drag to the left but not down, over the sidebar footer", () => {
    act(() => useToastAnchorStore.setState({ anchor: { bottom: 80, left: 13, width: 230 } }));
    toast.success("Archived");
    runTimers();
    const shown = document.querySelector<HTMLElement>("[data-sonner-toast]")!;
    expect(shown).toHaveAttribute("data-y-position", "bottom");
    shown.setPointerCapture = () => {};

    const dragTo = (clientX: number, clientY: number): void => {
      fireEvent.pointerDown(shown, { button: 0, clientX: 100, clientY: 100 });
      // The first move only settles the axis.
      fireEvent.pointerMove(shown, { clientX, clientY });
      fireEvent.pointerMove(shown, { clientX, clientY });
    };
    dragTo(100, 160);
    expect(shown.style.getPropertyValue("--swipe-amount-y")).toBe("0px");
    fireEvent.pointerUp(shown);
    dragTo(70, 100);
    expect(shown.style.getPropertyValue("--swipe-amount-x")).toBe("-30px");
  });
});
