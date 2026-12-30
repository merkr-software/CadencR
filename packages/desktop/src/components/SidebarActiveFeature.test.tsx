import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@/test-utils";
import { SidebarContext } from "@/components/SidebarContext";
import {
  ActiveRowTap,
  ActiveSidebarSections,
  SidebarActiveFeatureProvider,
} from "./SidebarActiveFeature";

const mocks = vi.hoisted(() => ({
  layout: { phone: true, docked: false },
  navigateToConversation: vi.fn(),
  location: { pathname: "/", search: {} as Record<string, unknown> },
  sectionRenders: 0,
  lastProps: {
    activeProjectId: null as number | null,
    activeFeatureId: null as number | null,
    onSelectFeature: null as ((id: number) => void) | null,
  },
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useRouterState: (options?: {
    select?: (state: {
      location: { pathname: string; search?: Record<string, unknown> };
    }) => unknown;
  }) => {
    const state = { location: mocks.location };
    return options?.select ? options.select(state) : state;
  },
}));

vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => mocks.layout.phone }));
vi.mock("@/hooks/useDockedSidebar", () => ({ useDockedSidebar: () => mocks.layout.docked }));
vi.mock("@/lib/conversation-route", () => ({
  navigateToConversation: mocks.navigateToConversation,
}));

vi.mock("@/components/SidebarSections", () => ({
  SidebarSections: ({
    activeProjectId,
    activeFeatureId,
    onSelectFeature,
  }: {
    activeProjectId: number | null;
    activeFeatureId: number | null;
    onSelectFeature: (id: number) => void;
  }) => {
    mocks.sectionRenders += 1;
    mocks.lastProps = { activeProjectId, activeFeatureId, onSelectFeature };
    return (
      <div data-testid="active-ids">
        {`${activeProjectId ?? "none"}:${activeFeatureId ?? "none"}`}
      </div>
    );
  },
}));

function renderTree() {
  return render(
    <SidebarActiveFeatureProvider>
      <ActiveSidebarSections showsSamples={false} />
    </SidebarActiveFeatureProvider>,
  );
}

describe("SidebarActiveFeature", () => {
  beforeEach(() => {
    mocks.location = {
      pathname: "/ws-session/ws-feature-1",
      search: { projectId: 1, featureId: 1 },
    };
    mocks.sectionRenders = 0;
    mocks.lastProps = { activeProjectId: null, activeFeatureId: null, onSelectFeature: null };
  });

  it("syncs selection across programmatic route changes without a second render", () => {
    const { rerender } = renderTree();
    expect(screen.getByTestId("active-ids")).toHaveTextContent("1:1");
    act(() => mocks.lastProps.onSelectFeature?.(1));

    // Programmatic switch (e.g. archive auto-advance from 1 -> 2) should render sections once.
    mocks.sectionRenders = 0;
    mocks.location = {
      pathname: "/ws-session/ws-feature-2",
      search: { projectId: 1, featureId: 2 },
    };
    rerender(
      <SidebarActiveFeatureProvider>
        <ActiveSidebarSections showsSamples={false} />
      </SidebarActiveFeatureProvider>,
    );
    expect(screen.getByTestId("active-ids")).toHaveTextContent("1:2");
    expect(mocks.sectionRenders).toBe(1);

    // Leaving for Settings retains feature 2, not the archived feature 1.
    mocks.location = { pathname: "/settings", search: {} };
    rerender(
      <SidebarActiveFeatureProvider>
        <ActiveSidebarSections showsSamples={false} />
      </SidebarActiveFeatureProvider>,
    );
    expect(screen.getByTestId("active-ids")).toHaveTextContent("none:2");
  });

  it("clears selection on the home route and keeps it cleared when visiting Settings", () => {
    const { rerender } = renderTree();
    act(() => mocks.lastProps.onSelectFeature?.(1));

    // Archiving the last conversation navigates to /?projectId=1.
    mocks.sectionRenders = 0;
    mocks.location = { pathname: "/", search: { projectId: 1 } };
    rerender(
      <SidebarActiveFeatureProvider>
        <ActiveSidebarSections showsSamples={false} />
      </SidebarActiveFeatureProvider>,
    );
    expect(screen.getByTestId("active-ids")).toHaveTextContent("1:none");
    expect(mocks.sectionRenders).toBe(1);

    // Visiting Settings afterwards does not resurrect the archived conversation.
    mocks.location = { pathname: "/settings", search: {} };
    rerender(
      <SidebarActiveFeatureProvider>
        <ActiveSidebarSections showsSamples={false} />
      </SidebarActiveFeatureProvider>,
    );
    expect(screen.getByTestId("active-ids")).toHaveTextContent("none:none");
  });
});

describe("ActiveRowTap", () => {
  const setCollapsed = vi.fn();
  const tree = () => (
    <SidebarContext.Provider value={{ collapsed: false, setCollapsed }}>
      <SidebarActiveFeatureProvider>
        <ActiveRowTap>
          {[1, 2].map((id) => (
            <div
              key={id}
              role="button"
              tabIndex={0}
              data-nav-type="feature"
              data-nav-id={id}
              data-nav-project-id={7}
            >
              <span>{`Conversation ${id}`}</span>
              <button type="button">{`Pin ${id}`}</button>
            </div>
          ))}
          <div role="button" tabIndex={0} data-remote-conversation="far">
            Conversation elsewhere
          </div>
        </ActiveRowTap>
      </SidebarActiveFeatureProvider>
    </SidebarContext.Provider>
  );
  const tap = (text: string): void => void fireEvent.click(screen.getByText(text));

  beforeEach(() => {
    mocks.layout = { phone: true, docked: false };
    mocks.location = {
      pathname: "/ws-session/ws-feature-1",
      search: { projectId: 7, featureId: 1 },
    };
    setCollapsed.mockClear();
    mocks.navigateToConversation.mockClear();
  });

  it("closes the list over the open conversation, not from another row or a row's button", () => {
    render(tree());
    tap("Conversation 2");
    tap("Pin 1");
    expect(setCollapsed).not.toHaveBeenCalled();
    tap("Conversation 1");
    expect(setCollapsed).toHaveBeenCalledWith(true);
    expect(mocks.navigateToConversation).not.toHaveBeenCalled();
  });

  it("closes the list over the open conversation of another machine", () => {
    const { rerender } = render(tree());
    tap("Conversation elsewhere");
    expect(setCollapsed).not.toHaveBeenCalled();
    mocks.location = { pathname: "/machines/node/conversations/far", search: {} };
    rerender(tree());
    tap("Conversation elsewhere");
    expect(setCollapsed).toHaveBeenCalledWith(true);
  });

  it("goes back to the conversation from Settings", () => {
    const { rerender } = render(tree());
    mocks.location = { pathname: "/settings", search: {} };
    rerender(tree());
    tap("Conversation 1");
    expect(mocks.navigateToConversation).toHaveBeenCalledWith(expect.anything(), 7, 1, {
      featureKnown: true,
    });
  });

  it("never closes a docked sidebar, but goes back from Settings there too", () => {
    mocks.layout.docked = true;
    const { rerender } = render(tree());
    tap("Conversation 1");
    expect(setCollapsed).not.toHaveBeenCalled();
    mocks.location = { pathname: "/settings", search: {} };
    rerender(tree());
    tap("Conversation 1");
    expect(mocks.navigateToConversation).toHaveBeenCalledTimes(1);
  });

  it("leaves the desktop sidebar alone", () => {
    mocks.layout = { phone: false, docked: false };
    render(tree());
    tap("Conversation 1");
    expect(setCollapsed).not.toHaveBeenCalled();
  });
});
