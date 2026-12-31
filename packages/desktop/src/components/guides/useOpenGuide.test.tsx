import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { SidebarContext } from "@/components/SidebarContext";
import { writeSavedFeature } from "@/lib/saved-feature";
import type { GuideId } from "@/lib/guides/guide-types";
import {
  activateFeatureTab,
  getFocusedTab,
  selectFeatureLayout,
  useFeatureLayoutStore,
} from "@/stores/feature-layout-store";
import { useGuideStore } from "@/stores/guide-store";
import { useOpenGuide } from "./useOpenGuide";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  start: vi.fn(),
  onStarted: null as ((featureId: number) => void) | null,
  navigateToConversation: vi.fn(),
  openSettingsSection: vi.fn(() => Promise.resolve()),
  prefillComposer: vi.fn(),
  projects: [] as { id: number }[],
  /** The conversations of a project, by its id. */
  fetchFeatures: vi.fn<(projectId: number) => Promise<{ id: number; status: string }[]>>(),
  toastError: vi.fn(),
  isProvisional: false,
}));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({
    fetchQuery: ({ project_id }: { project_id: number }) => mocks.fetchFeatures(project_id),
    getQueryData: ([key]: string[]) =>
      key === "feature-9" && mocks.isProvisional ? { status: "provisional" } : undefined,
  }),
}));
vi.mock("@/lib/api-errors", () => ({ toastError: mocks.toastError }));
vi.mock("@/api/generated", () => ({
  FeatureStatus: { archived: "archived", provisional: "provisional" },
  getGetFeatureQueryKey: (id: number) => [`feature-${id}`],
  getListFeatureDraftsQueryKey: () => ["drafts"],
  getListFeaturesQueryOptions: (params: { project_id: number }) => params,
  useListProjects: () => ({ data: mocks.projects, isLoading: false }),
}));
vi.mock("@/lib/conversation-route", () => ({
  navigateToConversation: mocks.navigateToConversation,
}));
vi.mock("@/lib/settings-navigation", () => ({ openSettingsSection: mocks.openSettingsSection }));
vi.mock("@/stores/ws-session-store", () => ({
  useWsSessionStore: { getState: () => ({ prefillComposer: mocks.prefillComposer }) },
}));
vi.mock("@/hooks/useStartConversation", () => ({
  useStartConversation: (options: { onStarted: (featureId: number) => void }) => {
    mocks.onStarted = options.onStarted;
    return { start: mocks.start, isPending: false };
  },
}));

const playing = () => useGuideStore.getState().playing;
const open = (id: GuideId, tour?: readonly GuideId[]) => {
  const { result } = renderHook(() => useOpenGuide());
  act(() => result.current.open(id, tour));
  return result;
};

beforeEach(() => {
  mocks.isProvisional = false;
  vi.clearAllMocks();
  localStorage.clear();
  mocks.projects = [{ id: 1 }, { id: 2 }];
  mocks.fetchFeatures.mockResolvedValue([{ id: 9, status: "active" }]);
  useGuideStore.setState({ playing: null, moments: [] });
});

describe("useOpenGuide", () => {
  it("goes to the Agents page for its guide", () => {
    open("agents-grids");
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/agents" });
    expect(playing()).toMatchObject({ id: "agents-grids", origin: "user" });
  });

  it("starts a conversation in the last used project, then plays", () => {
    writeSavedFeature({ projectId: 2, featureId: 9 });
    open("worktrees");
    expect(mocks.start).toHaveBeenCalledWith(2);
    expect(playing()).toBeNull();
    act(() => mocks.onStarted?.(12));
    expect(playing()).toMatchObject({ id: "worktrees", origin: "user" });
  });

  it("keeps the tour, also through the start of a conversation", () => {
    const tour: GuideId[] = ["agents-grids", "worktrees"];
    open("agents-grids", tour);
    expect(playing()?.tour).toEqual(tour);
    open("worktrees", tour);
    act(() => mocks.onStarted?.(12));
    expect(playing()).toMatchObject({ id: "worktrees", tour });
  });

  it("stops there when the user leaves the tour while the conversation starts", () => {
    const tour: GuideId[] = ["agents-grids", "worktrees"];
    open("agents-grids", tour);
    open("worktrees", tour);
    act(() => useGuideStore.getState().close());
    act(() => mocks.onStarted?.(12));
    expect(playing()).toBeNull();
  });

  it("says when a guide is about to show, not before", () => {
    const onOpened = vi.fn();
    const { result } = renderHook(() => useOpenGuide(onOpened));
    act(() => result.current.open("worktrees"));
    expect(onOpened).not.toHaveBeenCalled();
    act(() => mocks.onStarted?.(12));
    expect(onOpened).toHaveBeenCalledTimes(1);
  });

  it("takes the first project when the last one is gone", () => {
    writeSavedFeature({ projectId: 7, featureId: 9 });
    open("worktrees");
    expect(mocks.start).toHaveBeenCalledWith(1);
  });

  it("plays where it is when there is no project", () => {
    mocks.projects = [];
    open("worktrees");
    expect(mocks.start).not.toHaveBeenCalled();
    expect(playing()).toMatchObject({ id: "worktrees" });
  });

  it("writes a guide's example in the conversation it starts", () => {
    open("council");
    act(() => mocks.onStarted?.(12));
    expect(mocks.prefillComposer).toHaveBeenCalledWith("ws-feature-12", "/cadencr:council ");
    expect(playing()).toMatchObject({ id: "council" });

    mocks.prefillComposer.mockClear();
    open("worktrees");
    act(() => mocks.onStarted?.(13));
    expect(mocks.prefillComposer).not.toHaveBeenCalled();
  });

  it("opens the last conversation on the tab a guide explains", async () => {
    writeSavedFeature({ projectId: 2, featureId: 9 });
    const result = open("review-changes");
    expect(result.current.isPending).toBe(true);
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(mocks.fetchFeatures).toHaveBeenCalledWith(2);
    expect(mocks.navigateToConversation).toHaveBeenCalledWith(mocks.navigate, 2, 9, {
      focusTab: "git",
    });
    expect(playing()).toMatchObject({ id: "review-changes" });
  });

  it.each([
    ["its project is gone", { projectId: 7, featureId: 9 }, [{ id: 9, status: "active" }], 1],
    ["it was deleted", { projectId: 2, featureId: 9 }, [], 2],
    ["it is archived", { projectId: 2, featureId: 9 }, [{ id: 9, status: "archived" }], 2],
  ])("starts a conversation when %s", async (_why, saved, features, project) => {
    writeSavedFeature(saved);
    mocks.fetchFeatures.mockResolvedValue(features);
    open("tabs");
    await waitFor(() => expect(mocks.start).toHaveBeenCalledWith(project));
    expect(mocks.navigateToConversation).not.toHaveBeenCalled();
  });

  it("shows a tab in a started conversation when the last one is still a draft", async () => {
    mocks.isProvisional = true;
    writeSavedFeature({ projectId: 2, featureId: 9 });
    mocks.fetchFeatures.mockResolvedValue([
      { id: 8, status: "archived" },
      { id: 7, status: "active" },
    ]);
    open("review-changes");
    await waitFor(() =>
      expect(mocks.navigateToConversation).toHaveBeenCalledWith(mocks.navigate, 2, 7, {
        focusTab: "git",
      }),
    );
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it("brings back the tab of a conversation already on screen", async () => {
    writeSavedFeature({ projectId: 2, featureId: 9 });
    activateFeatureTab(9, "git");
    const result = open("tabs");
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(getFocusedTab(selectFeatureLayout(9)(useFeatureLayoutStore.getState()))).toBe("agent");
  });

  it("leaves alone a guide that opened after the tour was left", async () => {
    writeSavedFeature({ projectId: 2, featureId: 9 });
    const tour: GuideId[] = ["agents-grids", "tabs"];
    open("agents-grids", tour);
    const result = open("tabs", tour);
    act(() => useGuideStore.getState().close());
    act(() => useGuideStore.getState().play("browser", "auto"));
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(playing()).toMatchObject({ id: "browser", origin: "auto" });
  });

  it("says so when the last conversation cannot be looked up", async () => {
    writeSavedFeature({ projectId: 2, featureId: 9 });
    mocks.fetchFeatures.mockRejectedValue(new Error("offline"));
    open("tabs");
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled());
    expect(playing()).toBeNull();
  });

  it("stops there when the user leaves the tour during the lookup", async () => {
    writeSavedFeature({ projectId: 2, featureId: 9 });
    const tour: GuideId[] = ["agents-grids", "tabs"];
    open("agents-grids", tour);
    const result = open("tabs", tour);
    act(() => useGuideStore.getState().close());
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(mocks.navigateToConversation).not.toHaveBeenCalled();
    expect(playing()).toBeNull();
  });

  it("opens the settings page of the machines", () => {
    open("machines");
    expect(mocks.openSettingsSection).toHaveBeenCalledWith("paired-machines");
    expect(playing()).toMatchObject({ id: "machines" });
  });

  it("stays on the page for the sidebar, and unfolds it", () => {
    const setCollapsed = vi.fn();
    const { result } = renderHook(() => useOpenGuide(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <SidebarContext.Provider value={{ collapsed: true, setCollapsed }}>
          {children}
        </SidebarContext.Provider>
      ),
    });
    act(() => result.current.open("for-me"));
    expect(setCollapsed).toHaveBeenCalledWith(false);
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(playing()).toMatchObject({ id: "for-me" });
  });
});
