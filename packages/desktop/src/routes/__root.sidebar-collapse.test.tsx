import {
  type ComponentType,
  type ReactNode,
  useCallback,
  useState,
  useSyncExternalStore,
} from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { act, fireEvent, screen, waitFor } from "@/test-utils";
import { noPluginIndicators, renderWithQueries } from "@/test-fixtures/render-with-queries";
import { useSidebarCollapsed } from "@/components/SidebarContext";
import {
  clearDesktopBridgeOverrideForTests,
  setDesktopBridgeOverrideForTests,
} from "@/lib/desktop-bridge";
import { DEFAULT_SIDEBAR_CONFIG } from "@/lib/sidebar-config";
import { useSidebarConfigStore } from "@/stores/sidebar-config-store";
import { API_BASE_URL, server } from "@/test/msw-server";

const render = renderWithQueries(noPluginIndicators);

/**
 * Guards the 0.11.3 regression where `Cmd+B` faded the sidebar out but left its
 * panel reserving the width. Mounts the real `ui/resizable` — the mock in
 * `__root.test.tsx` cannot show it — and toggles through `SidebarContext`.
 */
const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    mockNavigate: vi.fn(),
    touch: false,
    width: { value: "256" as string | null, isFetched: true },
    widthWrites: [] as string[],
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    loadWidth(value: string) {
      this.width = { value, isFetched: true };
      listeners.forEach((listener) => listener());
    },
  };
});

// The machine registry (mesh) has its own tests.
vi.mock("@/lib/mesh/machine-registry", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startMachineRegistry: () => () => undefined,
}));

vi.mock("@tanstack/react-router", () => ({
  createRootRoute: (opts: { component: unknown }) => ({ options: opts }),
  Outlet: () => {
    const { collapsed, setCollapsed } = useSidebarCollapsed();
    return (
      <button type="button" data-testid="toggle" onClick={() => setCollapsed(!collapsed)}>
        toggle
      </button>
    );
  },
  useMatch: () => undefined,
  useNavigate: () => mocks.mockNavigate,
  useRouterState: (options?: {
    select?: (state: {
      location: { pathname: string; search?: Record<string, unknown> };
      matches: { pathname: string }[];
    }) => unknown;
  }) => {
    const state = { location: { pathname: "/", search: {} }, matches: [{ pathname: "/" }] };
    return options?.select ? options.select(state) : state;
  },
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

vi.mock("@tanstack/react-hotkeys", () => ({ useHotkeys: vi.fn() }));
vi.mock("@/hooks/useIsTouchDevice", () => ({ useIsTouchDevice: () => mocks.touch }));
// Launch dialogs read the calendar and localStorage and need the language
// provider; the layout under test does not depend on them.
vi.mock("@/components/LaunchDialogs", () => ({ LaunchDialogs: () => null }));

vi.mock("@/hooks/useSetting", () => ({
  useSetting: (key: string) => {
    const width = useSyncExternalStore(mocks.subscribe, () => mocks.width);
    const [value, setStored] = useState<string | null>(null);
    const setValue = useCallback((next: string) => {
      setStored(next);
      return Promise.resolve(true);
    }, []);
    if (key === "sidebar_left_width") {
      const setWidth = (next: string) => {
        mocks.widthWrites.push(next);
        return Promise.resolve(true);
      };
      return { ...width, isLoading: false, setValue: setWidth, isSaving: false };
    }
    return { value, setValue, isLoading: false, isFetched: true, isSaving: false };
  },
  useSettingWriter: () => ({ setValue: vi.fn(), isSaving: false }),
}));

vi.mock("@/api/settings", () => ({
  useGetWorkspaceSettings: vi.fn(() => ({ data: [], isLoading: false })),
  settingsArrayToMap: vi.fn(() => ({})),
  getWorkspaceSettingsQueryKey: () => ["workspace", "settings"] as const,
}));

vi.mock("@/components/Sidebar", () => ({
  Sidebar: () => <div data-testid="sidebar">Sidebar</div>,
}));

vi.mock("@/components/CommandPalette", () => ({ CommandPalette: () => null }));

import { Route } from "./__root";
import { panelShare } from "@/test/panel-share";
import { setupRootLayout } from "@/test/root-layout";

beforeEach(setupRootLayout);

const GROUP_WIDTH = 800;
const GROUP_HEIGHT = 600;

function RootLayout() {
  const Component = (Route as unknown as { options: { component: ComponentType } }).options
    .component;
  return <Component />;
}

function sidebarPanel(): HTMLElement {
  const panel = document.querySelector<HTMLElement>("#sidebar");
  if (!panel) throw new Error("sidebar panel not rendered");
  return panel;
}

function sidebarWidth(): number {
  return (panelShare(sidebarPanel()) ?? 0) * GROUP_WIDTH;
}

describe("global sidebar collapse", () => {
  afterEach(() => {
    clearDesktopBridgeOverrideForTests();
    vi.restoreAllMocks();
    mocks.touch = false;
    mocks.width = { value: "256", isFetched: true };
    mocks.widthWrites = [];
    useSidebarConfigStore.setState({ config: DEFAULT_SIDEBAR_CONFIG });
  });

  it("hands the sidebar's width back to the main panel and takes it back", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, GROUP_WIDTH, GROUP_HEIGHT),
    );
    render(<RootLayout />);
    const expandedGrow = sidebarPanel().style.flexGrow;
    expect(Number(expandedGrow)).toBeGreaterThan(0);

    act(() => screen.getByTestId("toggle").click());
    expect(sidebarPanel().style.flexGrow).toBe("0");

    act(() => screen.getByTestId("toggle").click());
    expect(sidebarPanel().style.flexGrow).toBe(expandedGrow);
  });

  it("applies a stored width that loads after mount and expands back to it", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, GROUP_WIDTH, GROUP_HEIGHT),
    );
    // Pixel sizes resolve against the panels' offsetWidth, which jsdom leaves at 0.
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (!this.hasAttribute("data-panel")) return 0;
      return (panelShare(this) ?? 1 / 2) * GROUP_WIDTH;
    });
    // The width query has not started yet: not loading, but not fetched either.
    mocks.width = { value: null, isFetched: false };
    render(<RootLayout />);
    // The mount-time layout event must not persist the default over the stored width.
    expect(mocks.widthWrites).toEqual([]);
    act(() => mocks.loadWidth("320"));
    expect(sidebarWidth()).toBeCloseTo(320);

    act(() => screen.getByTestId("toggle").click());
    expect(sidebarPanel().style.flexGrow).toBe("0");

    act(() => screen.getByTestId("toggle").click());
    expect(sidebarWidth()).toBeCloseTo(320);
  });

  it("reveals the Zen sidebar over the page while keeping the dock collapsed", async () => {
    server.use(
      http.get(`${API_BASE_URL}/api/workspace/settings/custom_tab_replacements`, () =>
        HttpResponse.json({ value: null }),
      ),
      http.get(`${API_BASE_URL}/api/plugin-tabs`, () => HttpResponse.json([])),
    );
    const setBrowserSuppressed = vi.fn(() => Promise.resolve());
    setDesktopBridgeOverrideForTests({ isElectron: true, setBrowserSuppressed });
    useSidebarConfigStore.setState({ config: { ...DEFAULT_SIDEBAR_CONFIG, rail: "zen" } });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, GROUP_WIDTH, GROUP_HEIGHT),
    );
    render(<RootLayout />);
    const sidebar = screen.getByText("Sidebar");
    const main = screen.getByTestId("toggle");
    const dockedSize = sidebarPanel().style.flexGrow;
    fireEvent.click(main);
    const reveal = document.querySelector<HTMLElement>("[data-sidebar-zen-reveal]")!;
    const floating = document.querySelector("[data-sidebar-zen-panel]");
    expect(reveal).toHaveAttribute("data-sidebar-zen-reveal", "closed");
    expect(floating).toHaveAttribute("inert");
    expect(document.querySelector("[data-sidebar-rail]")).toBeNull();
    expect(setBrowserSuppressed).not.toHaveBeenCalled();

    fireEvent.pointerOver(reveal, { pointerType: "touch", buttons: 0 });
    expect(reveal).toHaveAttribute("data-sidebar-zen-reveal", "closed");
    fireEvent.pointerOver(reveal, { pointerType: "mouse", buttons: 0 });
    expect(reveal).toHaveAttribute("data-sidebar-zen-reveal", "open");
    expect(floating).not.toHaveAttribute("inert");
    expect(setBrowserSuppressed).toHaveBeenLastCalledWith(true);
    expect(sidebarPanel().style.flexGrow).toBe("0");
    expect(screen.getByText("Sidebar")).toBe(sidebar);
    expect(screen.getByTestId("toggle")).toBe(main);

    fireEvent.pointerOut(reveal, { pointerType: "mouse", relatedTarget: main });
    await waitFor(() => expect(reveal).toHaveAttribute("data-sidebar-zen-reveal", "closed"));
    fireEvent.pointerOver(reveal, { pointerType: "mouse", buttons: 0 });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(reveal).toHaveAttribute("data-sidebar-zen-reveal", "closed");
    expect(setBrowserSuppressed).toHaveBeenLastCalledWith(false);

    fireEvent.click(main);
    expect(reveal).not.toHaveAttribute("data-sidebar-zen-reveal");
    expect(sidebarPanel().style.flexGrow).toBe(dockedSize);
  });

  it("keeps the sidebar docked when expanded on a touch device using the desktop layout", () => {
    mocks.touch = true;
    useSidebarConfigStore.setState({ config: { ...DEFAULT_SIDEBAR_CONFIG, rail: "zen" } });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, GROUP_WIDTH, GROUP_HEIGHT),
    );
    render(<RootLayout />);
    const main = screen.getByTestId("toggle");
    const dockedSize = sidebarPanel().style.flexGrow;
    fireEvent.click(main);
    expect(sidebarPanel().style.flexGrow).toBe("0");
    expect(document.querySelector("[data-sidebar-zen-reveal]")).toBeNull();
    fireEvent.click(main);
    expect(sidebarPanel().style.flexGrow).toBe(dockedSize);
  });
});
