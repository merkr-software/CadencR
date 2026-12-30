// @vitest-environment jsdom

import { useContext, useRef, useState } from "react";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SidebarWorkspacesContext } from "@/hooks/useSidebarWorkspaces";
import { useSidebarWorkspaceSwipe } from "@/hooks/useSidebarWorkspaceSwipe";
import { getTheme } from "@/lib/themes";

const workspaces = [
  { id: "first", name: "First" },
  { id: "middle", name: "Middle" },
  { id: "last", name: "Last" },
];
const themeForWorkspace = () => getTheme("cadencr-dark");

function Sidebar({ enabled }: { enabled: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const { activeWorkspace } = useContext(SidebarWorkspacesContext);
  const preview = useSidebarWorkspaceSwipe(ref, enabled, themeForWorkspace);
  return (
    <aside data-app-sidebar>
      <div ref={ref} data-testid="track">
        {preview?.workspace.name}
        <div data-testid="horizontal-scroll" style={{ overflowX: "auto" }} />
      </div>
      <div data-sidebar-workspace-icons>
        {workspaces.map(({ id, name }) => (
          <button
            key={id}
            data-sidebar-workspace-icon={id}
            aria-pressed={activeWorkspace.id === id}
          >
            {name}
          </button>
        ))}
      </div>
    </aside>
  );
}

function Fixture({ enabled = true }: { enabled?: boolean }) {
  const [activeWorkspace, setActiveWorkspace] = useState(workspaces[0]!);
  return (
    <SidebarWorkspacesContext
      value={{
        activeWorkspace,
        workspaces,
        projectWorkspaceIds: {},
        error: null,
        isLoading: false,
        isSaving: false,
        setActiveWorkspace: (id) => setActiveWorkspace(workspaces.find((item) => item.id === id)!),
        saveWorkspace: async () => false,
        moveProject: async () => false,
      }}
    >
      <output>{activeWorkspace.name}</output>
      <Sidebar enabled={enabled} />
    </SidebarWorkspacesContext>
  );
}

function setup(enabled = true) {
  render(<Fixture enabled={enabled} />);
  const track = screen.getByTestId("track");
  Object.defineProperty(track, "clientWidth", { value: 300 });
  return { track, sidebar: screen.getByRole("complementary"), current: screen.getByRole("status") };
}

function wheel(target: Element, init: WheelEventInit): boolean {
  const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(event);
    vi.advanceTimersByTime(16);
  });
  return event.defaultPrevented;
}

function settle(): void {
  act(() => vi.advanceTimersByTime(400));
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  document.documentElement.removeAttribute("data-animations");
  vi.useRealTimers();
});

describe("useSidebarWorkspaceSwipe", () => {
  it("moves the icon highlight with the list, then restores it on a cancelled reversal", () => {
    const { sidebar, current } = setup();
    const first = screen.getByRole("button", { name: "First" });
    const middle = screen.getByRole("button", { name: "Middle" });
    const last = screen.getByRole("button", { name: "Last" });
    const highlight = (button: HTMLElement) =>
      button.style.getPropertyValue("--sidebar-workspace-highlight");

    wheel(sidebar, { deltaX: 90 });
    expect(Number(highlight(first))).toBeCloseTo(0.7);
    expect(Number(highlight(middle))).toBeCloseTo(0.3);
    expect(first).toHaveAttribute("aria-pressed", "true");
    expect(middle).toHaveAttribute("aria-pressed", "false");

    wheel(sidebar, { deltaX: -120 });
    expect(highlight(middle)).toBe("");
    expect(Number(highlight(first))).toBeCloseTo(0.9);
    expect(Number(highlight(last))).toBeCloseTo(0.1);

    settle();
    expect(highlight(first)).toBe("");
    expect(highlight(last)).toBe("");
    expect(current).toHaveTextContent("First");
  });

  it("moves by the wheel deltas with the adjacent workspace before committing", () => {
    const { track, sidebar, current } = setup();
    expect(wheel(sidebar, { deltaX: -18 })).toBe(true);
    expect(track).toHaveTextContent("Last");
    expect(track.style.transform).toBe("translateX(18px)");
    expect(current).toHaveTextContent("First");

    wheel(sidebar, { deltaX: -22 });
    expect(track.style.transform).toBe("translateX(40px)");
    settle();
    expect(current).toHaveTextContent("First");
    expect(track.textContent).toBe("");
    expect(track.style.transform).toBe("");
  });

  it("wraps in both directions and settles once even after excess momentum", () => {
    const { track, sidebar, current } = setup();
    wheel(sidebar, { deltaX: -85 });
    wheel(sidebar, { deltaX: -400 });
    expect(track.style.transform).toBe("translateX(300px)");
    expect(current).toHaveTextContent("First");
    settle();
    expect(current).toHaveTextContent("Last");

    wheel(sidebar, { deltaX: 85 });
    expect(track).toHaveTextContent("First");
    settle();
    expect(current).toHaveTextContent("First");
  });

  it("follows reversals through the original workspace before deciding where to settle", () => {
    const { track, sidebar, current } = setup();
    wheel(sidebar, { deltaX: 85 });
    expect(track).toHaveTextContent("Middle");
    wheel(sidebar, { deltaX: -100 });
    expect(track).toHaveTextContent("Last");
    expect(track.style.transform).toBe("translateX(15px)");
    settle();
    expect(current).toHaveTextContent("First");
  });

  it("leaves vertical scrolling, zoom and horizontal overflow to Chromium", () => {
    const { track, sidebar, current } = setup();
    const overflow = screen.getByTestId("horizontal-scroll");
    Object.defineProperties(overflow, { scrollWidth: { value: 200 }, clientWidth: { value: 100 } });

    expect(wheel(sidebar, { deltaX: 3 })).toBe(false);
    expect(wheel(sidebar, { deltaX: 70, deltaY: 100 })).toBe(false);
    expect(wheel(sidebar, { deltaX: -85 })).toBe(false);
    settle();
    expect(wheel(sidebar, { deltaX: 100, ctrlKey: true })).toBe(false);
    expect(wheel(overflow, { deltaX: 120 })).toBe(false);
    settle();
    expect(current).toHaveTextContent("First");
    expect(track.style.transform).toBe("");
  });

  it("keeps the gesture working with motion disabled and without a preview", () => {
    document.documentElement.dataset.animations = "off";
    const { track, sidebar, current } = setup();
    wheel(sidebar, { deltaX: 100 });
    expect(track.textContent).toBe("");
    expect(track.style.transform).toBe("");
    settle();
    expect(current).toHaveTextContent("Middle");
  });

  it("does not intercept wheel events while disabled", () => {
    const { sidebar, current } = setup(false);
    expect(wheel(sidebar, { deltaX: 100 })).toBe(false);
    settle();
    expect(current).toHaveTextContent("First");
  });
});
