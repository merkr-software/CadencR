// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@/test-utils";
import {
  getGetFeatureQueryKey,
  getListActiveFeaturesQueryKey,
  getListFeaturesQueryKey,
  getListProjectsQueryKey,
} from "@/api/generated";
import { queryClient } from "@/lib/queryClient";
import { ToastScopeLine } from "./ToastScopeLine";

const sessions = vi.hoisted(() => ({ current: {} as Record<string, { featureTitle?: string }> }));

vi.mock("@/stores/ws-session-store", () => ({
  useWsSessionStore: { getState: () => ({ sessions: sessions.current }) },
}));

vi.mock("@/components/ProjectBadge", () => ({
  ProjectBadge: ({ projectId }: { projectId: number }) => <i data-testid={`badge-${projectId}`} />,
}));

function feature(id: number, projectId: number, title: string) {
  return { id, project_id: projectId, title };
}

describe("ToastScopeLine", () => {
  beforeEach(() => {
    queryClient.clear();
    sessions.current = {};
    queryClient.setQueryData(getListProjectsQueryKey(), [
      { id: 1, name: "cadencr", path: "/cadencr" },
      { id: 2, name: "landing", path: "/landing" },
    ]);
  });

  it("resolves a conversation's project, badge and title from the cache", () => {
    queryClient.setQueryData(getGetFeatureQueryKey(7), feature(7, 2, "Fix the footer"));
    render(<ToastScopeLine scope={{ featureId: 7 }} />);

    expect(screen.getByTestId("badge-2")).toBeTruthy();
    expect(screen.getByText("landing")).toBeTruthy();
    expect(screen.getByText("Fix the footer")).toBeTruthy();
  });

  it("finds a conversation that is not open in its project's sidebar list", () => {
    const listOf = (project_id: number) => getListFeaturesQueryKey({ project_id });
    queryClient.setQueryData(listOf(1), [feature(3, 1, "Other work")]);
    queryClient.setQueryData(listOf(2), [feature(9, 2, "Pricing page")]);
    // Archived conversations are paged: an object under the same key.
    queryClient.setQueryData([...listOf(2), "archived"], { pages: [], pageParams: [] });
    render(<ToastScopeLine scope={{ featureId: 9 }} />);

    expect(screen.getByText("landing")).toBeTruthy();
    expect(screen.getByText("Pricing page")).toBeTruthy();
  });

  it("prefers the title a session was just given", () => {
    queryClient.setQueryData(getListActiveFeaturesQueryKey(), [feature(9, 1, "Session 9")]);
    sessions.current = { "ws-feature-9": { featureTitle: "Rename the exporter" } };
    render(<ToastScopeLine scope={{ featureId: 9 }} />);

    expect(screen.getByText("Rename the exporter")).toBeTruthy();
    expect(screen.queryByText("Session 9")).toBeNull();
  });

  it("shows only the project when no conversation is given", () => {
    render(<ToastScopeLine scope={{ projectId: 1 }} />);

    expect(screen.getByText("cadencr")).toBeTruthy();
    expect(screen.queryByText("·")).toBeNull();
  });

  it("keeps naming a conversation archived while its toast is up", () => {
    queryClient.setQueryData(getListActiveFeaturesQueryKey(), [feature(9, 1, "Session 9")]);
    const scope = { featureId: 9 };
    render(<ToastScopeLine scope={scope} />).unmount();
    queryClient.setQueryData(getListActiveFeaturesQueryKey(), []);
    render(<ToastScopeLine scope={scope} />);

    expect(screen.getByText("Session 9")).toBeTruthy();
  });

  it("is left out when nothing is loaded", () => {
    queryClient.clear();
    const { container } = render(<ToastScopeLine scope={{ featureId: 7 }} />);

    expect(container).toBeEmptyDOMElement();
  });
});
