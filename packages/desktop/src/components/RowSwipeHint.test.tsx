import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@/test-utils";
import { useRowSwipeHintStore } from "@/stores/row-swipe-hint-store";
import { RowSwipeHint } from "./RowSwipeHint";

const layout = vi.hoisted(() => ({ phone: true, touch: true, docked: false }));
vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => layout.phone }));
vi.mock("@/hooks/useIsTouchDevice", () => ({ useIsTouchDevice: () => layout.touch }));

vi.mock("@/hooks/useDockedSidebar", () => ({ useDockedSidebar: () => layout.docked }));

const LEARNED_KEY = "cadencr.phone.rowSwipeLearned";
const hint = () => screen.queryByText(/Swipe a conversation left/);
const tray = () => screen.getByTestId("tray");

function List({ shown = true }: { shown?: boolean }) {
  return (
    <div data-sidebar-scroll>
      <RowSwipeHint listShown={shown} />
      <div data-row-swipe-tray data-testid="tray" />
    </div>
  );
}

describe("RowSwipeHint", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.removeItem(LEARNED_KEY);
    layout.phone = true;
    layout.touch = true;
    layout.docked = false;
    useRowSwipeHintStore.setState({ learned: false, peeked: false, rows: 1 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows on a phone's list of rows, not under a mouse nor in a docked sidebar", () => {
    const { unmount } = render(<List />);
    expect(hint()).toBeInTheDocument();
    unmount();

    layout.touch = false;
    const mouse = render(<List />);
    expect(hint()).toBeNull();
    mouse.unmount();

    layout.touch = true;
    layout.docked = true;
    render(<List />);
    expect(hint()).toBeNull();
  });

  it("follows the rows: gone with the last one, back with the next", () => {
    useRowSwipeHintStore.setState({ rows: 0 });
    render(<List />);
    expect(hint()).toBeNull();
    const { addRow } = useRowSwipeHintStore.getState();
    const removals: Array<() => void> = [];
    act(() => void removals.push(addRow(), addRow()));
    expect(hint()).toBeInTheDocument();
    act(() => removals[0]!());
    expect(hint()).toBeInTheDocument();
    act(() => removals[1]!());
    expect(hint()).toBeNull();
  });

  it("peeks at the first row's actions once, and gives way to a finger", () => {
    const { unmount } = render(<List />);
    act(() => void vi.advanceTimersByTime(1_000));
    expect(tray()).toHaveAttribute("data-peek");
    fireEvent.touchStart(document.body);
    expect(tray()).not.toHaveAttribute("data-peek");
    unmount();

    render(<List />);
    act(() => void vi.advanceTimersByTime(1_000));
    expect(tray()).not.toHaveAttribute("data-peek");
  });

  it("keeps its place while the row it taught is open, and leaves with the list", () => {
    const { rerender, unmount } = render(<List />);
    act(() => useRowSwipeHintStore.getState().learn());
    expect(hint()).toBeInTheDocument();
    expect(localStorage.getItem(LEARNED_KEY)).not.toBeNull();

    rerender(<List shown={false} />);
    rerender(<List />);
    expect(hint()).toBeNull();
    unmount();
    render(<List />);
    expect(hint()).toBeNull();
  });

  it("closes for good", () => {
    render(<List />);
    fireEvent.click(screen.getByRole("button", { name: "Close this tip" }));
    expect(hint()).toBeNull();
    expect(useRowSwipeHintStore.getState().learned).toBe(true);
  });
});
