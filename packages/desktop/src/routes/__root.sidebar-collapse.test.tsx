import {
  type ComponentType,
  type ReactNode,
  useCallback,
  useState,
  useSyncExternalStore,
} from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen } from "@/test-utils";
import { noPluginIndicators, renderWithQueries } from "@/test-fixtures/render-with-queries";
import { useSidebarCollapsed } from "@/components/SidebarContext";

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
  useRouter: () => ({ state: { location: { pathname: "/", search: {} } } }),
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
    vi.restoreAllMocks();
    mocks.width = { value: "256", isFetched: true };
    mocks.widthWrites = [];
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
});
