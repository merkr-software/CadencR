// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_CONFIG } from "@/lib/sidebar-config";
import { useLayoutFullscreenStore } from "@/stores/layout-fullscreen-store";
import { useSidebarConfigStore } from "@/stores/sidebar-config-store";

const media = vi.hoisted(() => ({ matches: false, listeners: new Set<() => void>() }));

beforeAll(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    get matches() {
      return media.matches;
    },
    addEventListener: (_: string, listener: () => void) => media.listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => media.listeners.delete(listener),
  }));
});

function resize(narrow: boolean): void {
  media.matches = narrow;
  act(() => media.listeners.forEach((listener) => listener()));
}

async function renderAutoCollapse(isMobile = false) {
  const { useSidebarAutoCollapse } = await import("./useSidebarAutoCollapse");
  return renderHook(() => useSidebarAutoCollapse(isMobile));
}

beforeEach(() => {
  media.matches = false;
  useSidebarConfigStore.setState({ config: { ...DEFAULT_SIDEBAR_CONFIG, autoCollapse: true } });
});

afterEach(() => {
  useLayoutFullscreenStore.setState({ active: false });
  useSidebarConfigStore.setState({ config: DEFAULT_SIDEBAR_CONFIG });
});

describe("useSidebarAutoCollapse", () => {
  it("folds the sidebar while the window is narrow, only when switched on", async () => {
    const { result } = await renderAutoCollapse();
    expect(result.current.autoCollapsed).toBe(false);
    resize(true);
    expect(result.current.autoCollapsed).toBe(true);
    resize(false);
    expect(result.current.autoCollapsed).toBe(false);

    act(() => useSidebarConfigStore.setState({ config: DEFAULT_SIDEBAR_CONFIG }));
    resize(true);
    expect(result.current.autoCollapsed).toBe(false);
  });

  it("lets the user expand it while narrow until the window widens again", async () => {
    media.matches = true;
    const { result } = await renderAutoCollapse();
    expect(result.current.autoCollapsed).toBe(true);

    let handled = true;
    act(() => {
      handled = result.current.onUserToggle(false);
    });
    // Expanding still goes through to clear a stored collapse.
    expect(handled).toBe(false);
    expect(result.current.autoCollapsed).toBe(false);

    act(() => {
      handled = result.current.onUserToggle(true);
    });
    // Collapsing while narrow hands it back to the auto fold, unstored.
    expect(handled).toBe(true);
    expect(result.current.autoCollapsed).toBe(true);

    act(() => result.current.onUserToggle(false));
    resize(false);
    resize(true);
    expect(result.current.autoCollapsed).toBe(true);
  });

  it("leaves wide windows and phones alone", async () => {
    const { result } = await renderAutoCollapse();
    let handled = true;
    act(() => {
      handled = result.current.onUserToggle(true);
    });
    expect(handled).toBe(false);

    media.matches = true;
    const phone = await renderAutoCollapse(true);
    expect(phone.result.current.autoCollapsed).toBe(false);
  });

  it("folds the sidebar in fullscreen, unstored, and leaves fullscreen when it is expanded", async () => {
    const { result } = await renderAutoCollapse();
    act(() => useLayoutFullscreenStore.getState().toggle());
    expect(result.current.autoCollapsed).toBe(true);

    let handled = true;
    act(() => {
      handled = result.current.onUserToggle(false);
    });
    expect(useLayoutFullscreenStore.getState().active).toBe(false);
    expect(handled).toBe(false);
    expect(result.current.autoCollapsed).toBe(false);
  });

  it("does not fold the phone sidebar in fullscreen", async () => {
    useLayoutFullscreenStore.setState({ active: true });
    const phone = await renderAutoCollapse(true);
    expect(phone.result.current.autoCollapsed).toBe(false);
  });
});
