import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen } from "@/test-utils";
import { noPluginIndicators, renderWithQueries } from "@/test-fixtures/render-with-queries";
import React from "react";

const render = renderWithQueries(noPluginIndicators);

const mocks = vi.hoisted(() => {
  const mockNavigate = vi.fn();
  const mockStopAllMutation = vi.fn(() => ({ mutate: vi.fn() }));
  const mockCreateFeatureMutation = vi.fn(() => ({ mutate: vi.fn(), isLoading: false }));
  const mockCreateSessionMutation = vi.fn(() => ({ mutate: vi.fn(), isLoading: false }));
  const mockDeleteFeatureMutation = vi.fn(() => ({ mutate: vi.fn() }));
  const mockUpdateStatusMutation = vi.fn(() => ({ mutate: vi.fn() }));
  return {
    mockNavigate,
    mockStopAllMutation,
    mockCreateFeatureMutation,
    mockCreateSessionMutation,
    mockDeleteFeatureMutation,
    mockUpdateStatusMutation,
  };
});

// The machine registry (mesh) has its own tests.
vi.mock("@/lib/mesh/machine-registry", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startMachineRegistry: () => () => undefined,
}));

vi.mock("@tanstack/react-router", () => ({
  createRootRoute: (opts: { component: unknown }) => ({ options: opts }),
  Outlet: () => <div data-testid="outlet">outlet content</div>,
  useMatch: () => undefined,
  useNavigate: () => mocks.mockNavigate,
  useRouter: () => ({ state: { location: { pathname: "/", search: {} } } }),
  useRouterState: (options?: {
    select?: (state: {
      location: { pathname: string; search?: Record<string, unknown> };
      matches: { pathname: string }[];
    }) => unknown;
  }) => {
    const state = {
      location: { pathname: "/", search: {} },
      matches: [{ pathname: "/" }],
    };
    return options?.select ? options.select(state) : state;
  },
  Link: ({ children, to }: { children: unknown; to: string }) => {
    const React = require("react");
    return React.createElement("a", { href: to }, children);
  },
}));

vi.mock("@tanstack/react-hotkeys", () => ({ useHotkeys: vi.fn() }));
// Launch dialogs read the calendar and localStorage and need the language
// provider; the layout under test does not depend on them.
vi.mock("@/components/LaunchDialogs", () => ({ LaunchDialogs: () => null }));
vi.mock("@/hooks/useSetting", () => ({
  useSetting: vi.fn(() => ({ value: "256", setValue: vi.fn(), isLoading: false })),
  useSettingWriter: vi.fn(() => ({ setValue: vi.fn(), isSaving: false })),
}));

vi.mock("@/api/settings", () => ({
  useGetWorkspaceSettings: vi.fn(() => ({ data: [], isLoading: false })),
  settingsArrayToMap: vi.fn(() => ({})),
  getWorkspaceSettingsQueryKey: () => ["workspace", "settings"] as const,
}));

vi.mock("@/components/Sidebar", () => ({
  Sidebar: () => <div data-testid="sidebar">Sidebar</div>,
}));

vi.mock("@/components/CommandPalette", () => ({
  CommandPalette: ({ open }: { open: boolean }) =>
    open ? <div data-testid="command-palette">CommandPalette</div> : null,
}));

vi.mock("@/components/ui/resizable", () => ({
  ResizablePanelGroup: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="panel-group">{children}</div>
  ),
  ResizablePanel: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="panel">{children}</div>
  ),
  ResizableHandle: () => <div data-testid="resize-handle" />,
}));

import { Route } from "./__root";
import { setupRootLayout } from "@/test/root-layout";

beforeEach(setupRootLayout);

function RootLayout() {
  const Component = (Route as unknown as { options: { component: React.ComponentType } }).options
    ?.component;
  if (!Component) return null;
  return <Component />;
}

describe("__root route (RootLayout)", () => {
  beforeEach(() => {
    mocks.mockNavigate.mockClear();
  });

  it("renders sidebar", () => {
    render(<RootLayout />);
    expect(screen.getByTestId("sidebar")).toBeInTheDocument();
  });

  it("renders outlet for main content", () => {
    render(<RootLayout />);
    expect(screen.getByTestId("outlet")).toBeInTheDocument();
  });

  it("renders resizable panel group", () => {
    render(<RootLayout />);
    expect(screen.getByTestId("panel-group")).toBeInTheDocument();
  });
});
