import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@/test-utils";
import React from "react";

const SAVED_FEATURE_KEY = "cadencr:last-opened-feature";

const mocks = vi.hoisted(() => {
  interface MockQueryResult<TData> {
    data: TData;
    isSuccess: boolean;
    error: Error | null;
    isPending?: boolean;
  }

  const mockNavigate = vi.fn();
  const location = { pathname: "/", search: {} as Record<string, unknown> };
  const phone = {
    isMobile: false,
    docked: false,
    collapsed: true,
    start: vi.fn(),
    isPending: false,
  };
  const mockUseSearch = vi.fn(() => ({}));
  const mockProjectsListQuery = vi.fn<() => MockQueryResult<unknown[]>>(() => ({
    data: [],
    isSuccess: false,
    error: null,
  }));
  const mockFeaturesListQuery = vi.fn<() => MockQueryResult<unknown[]>>(() => ({
    data: [],
    isSuccess: false,
    error: null,
  }));
  const mockDraftsQuery = vi.fn<() => { data?: unknown[]; isLoading: boolean }>(() => ({
    data: [],
    isLoading: false,
  }));
  return {
    mockDraftsQuery,
    phone,
    location,
    mockNavigate,
    mockUseSearch,
    mockProjectsListQuery,
    mockFeaturesListQuery,
  };
});

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: (_path: string) => (opts: { component: unknown; validateSearch?: unknown }) => ({
    options: opts,
    useSearch: mocks.mockUseSearch,
    useParams: vi.fn(() => ({})),
  }),
  useNavigate: () => mocks.mockNavigate,
  useRouterState: (options?: {
    select?: (state: {
      location: { pathname: string; search?: Record<string, unknown> };
    }) => unknown;
  }) => {
    // A hook of its own, as in the real one: React reports a call that is skipped.
    React.useRef(null);
    const state = { location: mocks.location };
    return options?.select ? options.select(state) : state;
  },
  Outlet: () => <div data-testid="outlet" />,
  Link: ({ children, to }: { children: unknown; to: string }) => {
    const React = require("react");
    return React.createElement("a", { href: to }, children);
  },
}));

vi.mock("@tanstack/react-hotkeys", () => ({ useHotkeys: vi.fn() }));

vi.mock("../api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/generated")>()),
  useListProjects: () => mocks.mockProjectsListQuery(),
  getListProjectsQueryKey: vi.fn(() => ["projects"]),
  useListFeatures: () => mocks.mockFeaturesListQuery(),
  useListFeatureDrafts: () => mocks.mockDraftsQuery(),
}));

vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => mocks.phone.isMobile }));
vi.mock("@/hooks/useStartConversation", () => ({
  useStartConversation: () => ({ start: mocks.phone.start, isPending: mocks.phone.isPending }),
}));
vi.mock("@/hooks/useDockedSidebar", () => ({ useDockedSidebar: () => mocks.phone.docked }));
vi.mock("@/components/PhoneListHome", () => ({
  PhoneListHome: () => <div data-testid="phone-list" />,
}));
vi.mock("@/components/SidebarContext", () => ({
  useSidebarCollapsed: () => ({ collapsed: mocks.phone.collapsed, setCollapsed: vi.fn() }),
}));

import { Route } from "./index";

/** Seed the last-opened feature the way `useSaveLastOpenedFeature` would. */
function seedSavedFeature(feature: { projectId: number; featureId: number; activeTab?: string }) {
  window.localStorage.setItem(SAVED_FEATURE_KEY, JSON.stringify(feature));
}

function HomePage() {
  (Route as unknown as { useSearch: typeof mocks.mockUseSearch }).useSearch = mocks.mockUseSearch;
  const Component = (Route as unknown as { options: { component: React.ComponentType } }).options
    ?.component;
  if (!Component) return null;
  return <Component />;
}

/** `#/?projectId=`: the location and the page's own search say the same. */
function askForProject(projectId: number): void {
  mocks.mockUseSearch.mockReturnValue({ projectId });
  mocks.location.search = { projectId };
}

describe("HomePage route", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mocks.mockNavigate.mockClear();
    Object.assign(mocks.location, { pathname: "/", search: {} });
    mocks.phone.isMobile = false;
    mocks.phone.docked = false;
    mocks.phone.collapsed = true;
    mocks.phone.isPending = false;
    mocks.phone.start.mockClear();
    mocks.mockUseSearch.mockReturnValue({});
    mocks.mockDraftsQuery.mockReturnValue({ data: [], isLoading: false });
    mocks.mockProjectsListQuery.mockReturnValue({ data: [], isSuccess: true, error: null });
    mocks.mockFeaturesListQuery.mockReturnValue({ data: [], isSuccess: true, error: null });
  });

  it("shows 'No projects yet' message when there are no projects", () => {
    render(<HomePage />);
    expect(screen.getByText("No projects yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add a project…" })).toBeInTheDocument();
  });

  it("goes back to the draft left open, in the project it has now", () => {
    seedSavedFeature({ projectId: 1, featureId: 9 });
    mocks.mockProjectsListQuery.mockReturnValue({
      data: [
        { id: 1, name: "P1", path: "/p1" },
        { id: 2, name: "P2", path: "/p2" },
      ],
      isSuccess: true,
      error: null,
    });
    mocks.mockFeaturesListQuery.mockReturnValue({
      data: [{ id: 5, title: "Feature 1" }],
      isSuccess: true,
      error: null,
    });
    mocks.mockDraftsQuery.mockReturnValueOnce({ data: undefined, isLoading: true });
    const { rerender } = render(<HomePage />);
    expect(mocks.mockNavigate).not.toHaveBeenCalled();
    mocks.mockDraftsQuery.mockReturnValue({ data: [{ id: 9, project_id: 2 }], isLoading: false });
    rerender(<HomePage />);
    expect(mocks.mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({ search: { cwd: "/p2", featureId: 9, projectId: 2 } }),
    );
  });

  it("shows 'No features' message when project has no features", () => {
    mocks.mockProjectsListQuery.mockReturnValue({
      data: [{ id: 1, name: "Test", path: "/test" }],
      isSuccess: true,
      error: null,
    });
    mocks.mockFeaturesListQuery.mockReturnValue({ data: [], isSuccess: true, error: null });
    render(<HomePage />);
    expect(screen.getByText("No features in this project yet")).toBeInTheDocument();
  });

  it("shows the welcome screen instead of reopening an archived-only conversation", () => {
    mocks.mockProjectsListQuery.mockReturnValue({
      data: [{ id: 1, name: "Test", path: "/test" }],
      isSuccess: true,
      error: null,
    });
    mocks.mockFeaturesListQuery.mockReturnValue({
      data: [{ id: 5, title: "Deleted conversation", status: "archived" }],
      isSuccess: true,
      error: null,
    });
    render(<HomePage />);
    expect(mocks.mockNavigate).not.toHaveBeenCalled();
    expect(screen.getByText("No features in this project yet")).toBeInTheDocument();
  });

  it("shows the list on a phone, and the last conversation once it is closed without a pick", () => {
    mocks.phone.isMobile = true;
    seedSavedFeature({ projectId: 1, featureId: 5 });
    mocks.mockProjectsListQuery.mockReturnValue({
      data: [{ id: 1, name: "Test", path: "/test" }],
      isSuccess: true,
      error: null,
    });
    mocks.mockFeaturesListQuery.mockReturnValue({
      data: [{ id: 5, title: "Feature 1" }],
      isSuccess: true,
      error: null,
    });
    const { rerender } = render(<HomePage />);
    // The drawer opens one commit after the page.
    expect(screen.getByTestId("phone-list")).toBeInTheDocument();
    mocks.phone.collapsed = false;
    rerender(<HomePage />);
    expect(screen.getByTestId("phone-list")).toBeInTheDocument();
    expect(mocks.mockNavigate).not.toHaveBeenCalled();

    mocks.phone.collapsed = true;
    rerender(<HomePage />);
    expect(mocks.mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({ params: { sessionId: "ws-feature-5" } }),
    );
  });

  it.each([
    ["another page", { pathname: "/settings", search: {} }],
    ["a project asked for", { pathname: "/", search: { projectId: 2 } }],
  ])("opens no conversation while the way to %s loads", (_, destination) => {
    mocks.phone.isMobile = true;
    mocks.phone.collapsed = false;
    mocks.mockProjectsListQuery.mockReturnValue({
      data: [{ id: 1, name: "Test", path: "/test" }],
      isSuccess: true,
      error: null,
    });
    mocks.mockFeaturesListQuery.mockReturnValue({
      data: [{ id: 5, title: "Feature 1" }],
      isSuccess: true,
      error: null,
    });
    const { rerender } = render(<HomePage />);
    // The location moves first and closes the drawer; this page is still matched.
    Object.assign(mocks.location, destination);
    mocks.phone.collapsed = true;
    rerender(<HomePage />);
    expect(screen.getByTestId("phone-list")).toBeInTheDocument();
    expect(mocks.mockNavigate).not.toHaveBeenCalled();

    // Back before it loaded: the drawer opens again one commit later.
    Object.assign(mocks.location, { pathname: "/", search: {} });
    rerender(<HomePage />);
    expect(screen.getByTestId("phone-list")).toBeInTheDocument();
    expect(mocks.mockNavigate).not.toHaveBeenCalled();
  });

  it("opens the last conversation beside a docked phone sidebar, as on desktop", () => {
    mocks.phone.isMobile = true;
    mocks.phone.docked = true;
    mocks.mockProjectsListQuery.mockReturnValue({
      data: [{ id: 1, name: "Test", path: "/test" }],
      isSuccess: true,
      error: null,
    });
    mocks.mockFeaturesListQuery.mockReturnValue({
      data: [{ id: 5, title: "Feature 1" }],
      isSuccess: true,
      error: null,
    });
    render(<HomePage />);
    expect(screen.queryByTestId("phone-list")).toBeNull();
    expect(mocks.mockNavigate).toHaveBeenCalled();
  });

  it("opens an asked-for project on a phone as on desktop", () => {
    mocks.phone.isMobile = true;
    askForProject(1);
    mocks.mockProjectsListQuery.mockReturnValue({
      data: [{ id: 1, name: "Test", path: "/test" }],
      isSuccess: true,
      error: null,
    });
    mocks.mockFeaturesListQuery.mockReturnValue({
      data: [{ id: 5, title: "Feature 1" }],
      isSuccess: true,
      error: null,
    });
    render(<HomePage />);
    expect(screen.queryByTestId("phone-list")).toBeNull();
    expect(mocks.mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({ params: { sessionId: "ws-feature-5" } }),
    );
  });

  it("offers a New conversation button and a menu for an asked-for empty project on a phone", async () => {
    mocks.phone.isMobile = true;
    askForProject(1);
    mocks.mockProjectsListQuery.mockReturnValue({
      data: [{ id: 1, name: "Test", path: "/test" }],
      isSuccess: true,
      error: null,
    });
    const { user } = render(<HomePage />);
    expect(screen.getByText("No conversations in this project yet")).toBeInTheDocument();
    expect(screen.queryByText(/Use the \+ button in the sidebar/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open menu" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "New conversation" }));
    expect(mocks.phone.start).toHaveBeenCalledWith(1);
  });

  it("disables New conversation while it is being created", () => {
    mocks.phone.isMobile = true;
    mocks.phone.isPending = true;
    askForProject(1);
    mocks.mockProjectsListQuery.mockReturnValue({
      data: [{ id: 1, name: "Test", path: "/test" }],
      isSuccess: true,
      error: null,
    });
    render(<HomePage />);
    expect(screen.getByRole("button", { name: "New conversation" })).toBeDisabled();
  });

  it("shows loading state initially", () => {
    mocks.mockProjectsListQuery.mockReturnValue({ data: [], isSuccess: false, error: null });
    mocks.mockFeaturesListQuery.mockReturnValue({ data: [], isSuccess: false, error: null });
    render(<HomePage />);
    expect(screen.getByText("Loading...")).toBeInTheDocument();
  });

  it("shows a startup error when initial queries fail", () => {
    mocks.mockProjectsListQuery.mockReturnValue({
      data: [],
      isSuccess: false,
      error: new Error("Request failed with status code 401"),
    });
    render(<HomePage />);
    expect(screen.getByText("Failed to load workspace")).toBeInTheDocument();
    expect(screen.getByText("Request failed with status code 401")).toBeInTheDocument();
  });

  it("navigates when project and feature exist", () => {
    mocks.mockProjectsListQuery.mockReturnValue({
      data: [{ id: 1, name: "Test", path: "/test" }],
      isSuccess: true,
      error: null,
    });
    mocks.mockFeaturesListQuery.mockReturnValue({
      data: [{ id: 5, title: "Feature 1" }],
      isSuccess: true,
      error: null,
    });
    render(<HomePage />);
    expect(mocks.mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/ws-session/$sessionId",
        params: { sessionId: "ws-feature-5" },
        search: { cwd: "/test", featureId: 5, projectId: 1 },
        replace: true,
      }),
    );
  });

  it("navigates to saved last-opened feature on startup", () => {
    seedSavedFeature({ projectId: 2, featureId: 10 });
    mocks.mockProjectsListQuery.mockReturnValue({
      data: [
        { id: 1, name: "P1", path: "/p1" },
        { id: 2, name: "P2", path: "/p2" },
      ],
      isSuccess: true,
      error: null,
    });
    mocks.mockFeaturesListQuery.mockReturnValue({
      data: [
        { id: 10, title: "Saved Feature" },
        { id: 11, title: "Other" },
      ],
      isSuccess: true,
      error: null,
    });
    render(<HomePage />);
    expect(mocks.mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/ws-session/$sessionId",
        params: { sessionId: "ws-feature-10" },
        search: { cwd: "/p2", featureId: 10, projectId: 2 },
      }),
    );
  });

  it("falls back to first feature when saved feature no longer exists", () => {
    seedSavedFeature({ projectId: 1, featureId: 999 });
    mocks.mockProjectsListQuery.mockReturnValue({
      data: [{ id: 1, name: "P1", path: "/p1" }],
      isSuccess: true,
      error: null,
    });
    mocks.mockFeaturesListQuery.mockReturnValue({
      data: [{ id: 5, title: "Feature 1" }],
      isSuccess: true,
      error: null,
    });
    render(<HomePage />);
    expect(mocks.mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/ws-session/$sessionId",
        params: { sessionId: "ws-feature-5" },
        search: { cwd: "/p1", featureId: 5, projectId: 1 },
      }),
    );
  });

  it("falls back to first feature when no saved feature exists", () => {
    mocks.mockProjectsListQuery.mockReturnValue({
      data: [{ id: 1, name: "P1", path: "/p1" }],
      isSuccess: true,
      error: null,
    });
    mocks.mockFeaturesListQuery.mockReturnValue({
      data: [{ id: 5, title: "Feature 1" }],
      isSuccess: true,
      error: null,
    });
    render(<HomePage />);
    expect(mocks.mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/ws-session/$sessionId",
        params: { sessionId: "ws-feature-5" },
        search: { cwd: "/p1", featureId: 5, projectId: 1 },
      }),
    );
  });
});
