import { useState, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PluginTabSummary } from "@/api/generated";
import type { PluginSurfaceOptions } from "@/components/plugin-surfaces/usePluginSurface";
import { OFF_ENABLEMENT, pluginTabSummary } from "@/components/plugin-tabs/plugin-tab-fixtures";
import { usePluginPageStore } from "@/lib/plugin-pages/page-store";
import { act, createTestQueryClient, render, screen, waitFor } from "@/test-utils";

import { PluginPagesHost } from "./PluginPagesHost";
import { PluginPageView } from "./PluginPageView";

const mocks = vi.hoisted(() => ({
  tabs: [] as PluginTabSummary[],
  started: vi.fn(),
  stopped: vi.fn(),
  options: {} as Record<string, PluginSurfaceOptions>,
}));

vi.mock("@/api/generated", async (importOriginal) => {
  const { useQuery } = await import("@tanstack/react-query");
  return {
    ...(await importOriginal<typeof import("@/api/generated")>()),
    usePluginTabList: (_params: unknown, options: { query: object }) =>
      useQuery({
        ...options.query,
        queryKey: ["/api/plugin-tabs"],
        queryFn: () => structuredClone(mocks.tabs),
      }),
  };
});
vi.mock("@/lib/plugin-tabs/availability", () => ({ pluginTabsAvailable: () => true }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/components/SidebarCollapsedChrome", () => ({ SidebarCollapsedChrome: () => null }));
vi.mock("@/components/SidebarContext", () => ({
  useSidebarCollapsed: () => ({ collapsed: false, setCollapsed: vi.fn() }),
}));
vi.mock("@/components/plugin-surfaces/usePluginSurface", async () => {
  const { useEffect, useMemo } = await import("react");
  return {
    usePluginSurface: (options: PluginSurfaceOptions) => {
      mocks.options[options.instanceId] = options;
      useEffect(() => {
        mocks.started(options.instanceId);
        return () => mocks.stopped(options.instanceId);
      }, [options.instanceId]);
      return useMemo(() => ({ phase: { kind: "ready" as const }, reload: vi.fn() }), []);
    },
  };
});

function page(id: string, overrides: Partial<PluginTabSummary> = {}): PluginTabSummary {
  return pluginTabSummary({ id, name: id, page: { label: id.toUpperCase() }, ...overrides });
}

let show: (id: string | null) => void = () => undefined;
function App(): ReactElement {
  const [shown, setShown] = useState<string | null>("jira");
  show = setShown;
  return (
    <>
      <PluginPagesHost />
      {shown ? <PluginPageView key={shown} pluginId={shown} /> : <p>Elsewhere</p>}
    </>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.options = {};
  mocks.tabs = [page("jira"), page("linear")];
  usePluginPageStore.setState({ opened: [], placeholders: {}, surfaces: {}, settingsOpen: null });
});

describe("custom pages", () => {
  it("start when opened, and keep running, hidden, while the user is elsewhere", async () => {
    render(<App />);
    expect(await screen.findByRole("heading", { name: "JIRA" })).toBeInTheDocument();
    await waitFor(() => expect(mocks.options["page:jira"]?.visible).toBe(true));
    expect(mocks.options["page:linear"]).toBeUndefined();

    act(() => show(null));
    await waitFor(() => expect(mocks.options["page:jira"].visible).toBe(false));
    act(() => show("jira"));
    await waitFor(() => expect(mocks.options["page:jira"].visible).toBe(true));
    expect(mocks.started).toHaveBeenCalledTimes(1);
    expect(mocks.stopped).not.toHaveBeenCalled();
  });

  it("belong to no conversation", async () => {
    render(<App />);
    await waitFor(() => expect(mocks.options["page:jira"]).toBeDefined());
    expect(mocks.options["page:jira"]).toMatchObject({
      featureId: null,
      context: null,
      surface: { kind: "page" },
    });
  });

  it("do not start while turned off, and say so", async () => {
    mocks.tabs = [
      page("jira", {
        enablement: OFF_ENABLEMENT,
      }),
    ];
    render(<App />);
    expect(await screen.findByText("jira is off")).toBeInTheDocument();
    expect(mocks.started).not.toHaveBeenCalled();
  });

  it("stop once turned off", async () => {
    const queryClient = createTestQueryClient();
    render(<App />, { queryClient });
    await waitFor(() => expect(mocks.started).toHaveBeenCalledTimes(1));
    act(() => {
      queryClient.setQueryData(
        ["/api/plugin-tabs"],
        [
          page("jira", {
            enablement: OFF_ENABLEMENT,
          }),
        ],
      );
    });
    await waitFor(() => expect(mocks.stopped).toHaveBeenCalledWith("page:jira"));
    expect(usePluginPageStore.getState().opened).toEqual([]);
  });

  it("name a page that is not installed", async () => {
    mocks.tabs = [];
    render(<App />);
    expect(await screen.findByText("This page isn't installed")).toBeInTheDocument();
  });
});
