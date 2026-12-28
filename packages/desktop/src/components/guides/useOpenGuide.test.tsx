import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { writeSavedFeature } from "@/lib/saved-feature";
import type { GuideId } from "@/lib/guides/guide-types";
import { useGuideStore } from "@/stores/guide-store";
import { useOpenGuide } from "./useOpenGuide";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  start: vi.fn(),
  onStarted: null as (() => void) | null,
  projects: [] as { id: number }[],
}));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@/api/generated", () => ({
  useListProjects: () => ({ data: mocks.projects, isLoading: false }),
}));
vi.mock("@/hooks/useStartConversation", () => ({
  useStartConversation: (options: { onStarted: () => void }) => {
    mocks.onStarted = options.onStarted;
    return { start: mocks.start, isPending: false };
  },
}));

const playing = () => useGuideStore.getState().playing;
const open = (id: GuideId, tour?: readonly GuideId[]) => {
  const { result } = renderHook(() => useOpenGuide());
  act(() => result.current.open(id, tour));
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.projects = [{ id: 1 }, { id: 2 }];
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
    act(() => mocks.onStarted?.());
    expect(playing()).toMatchObject({ id: "worktrees", origin: "user" });
  });

  it("keeps the tour, also through the start of a conversation", () => {
    const tour: GuideId[] = ["agents-grids", "worktrees"];
    open("agents-grids", tour);
    expect(playing()?.tour).toEqual(tour);
    open("worktrees", tour);
    act(() => mocks.onStarted?.());
    expect(playing()).toMatchObject({ id: "worktrees", tour });
  });

  it("stops there when the user leaves the tour while the conversation starts", () => {
    const tour: GuideId[] = ["agents-grids", "worktrees"];
    open("agents-grids", tour);
    open("worktrees", tour);
    act(() => useGuideStore.getState().close());
    act(() => mocks.onStarted?.());
    expect(playing()).toBeNull();
  });

  it("says when a guide is about to show, not before", () => {
    const onOpened = vi.fn();
    const { result } = renderHook(() => useOpenGuide(onOpened));
    act(() => result.current.open("worktrees"));
    expect(onOpened).not.toHaveBeenCalled();
    act(() => mocks.onStarted?.());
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
});
