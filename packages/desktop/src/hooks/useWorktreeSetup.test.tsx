import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

import { createSessionEntry } from "@/stores/ws-session-types";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { useWorktreeSetup, type WorktreeSetupInput } from "./useWorktreeSetup";

const mocks = vi.hoisted(() => ({
  settings: [] as { key: string; value: string }[],
}));

vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  useGetFeatureSettings: () => ({ data: mocks.settings }),
}));
vi.mock("@/hooks/useFeatureWorktreePath", () => ({
  useFeatureWorktreeInfo: () => ({ worktree: null, error: null, isLoading: false }),
}));

const PROVISIONAL = "feature/feature-4-8633";
const RENAMED = "feature/fix-the-header-8633";

const input: WorktreeSetupInput = {
  featureId: 4,
  projectId: 1,
  sessionId: "s1",
};

describe("useWorktreeSetup branch", () => {
  beforeEach(() => {
    mocks.settings = [];
    useWsSessionStore.setState({
      sessions: {
        s1: { ...createSessionEntry(), worktreeStatus: "ready", worktreeBranch: PROVISIONAL },
      },
    });
  });

  it("shows the WS-pushed branch until the feature's settings record one", () => {
    const { result } = renderHook(() => useWorktreeSetup(input));
    expect(result.current?.branch).toBe(PROVISIONAL);
  });

  it("follows the provisional branch's rename once the settings refetch", () => {
    mocks.settings = [{ key: "worktree_branch", value: PROVISIONAL }];
    const { result, rerender } = renderHook(() => useWorktreeSetup(input));
    expect(result.current?.branch).toBe(PROVISIONAL);

    // The rename sends `feature.updated` ["settings"]; the WS session entry
    // keeps the provisional name it got from `worktree.created`.
    mocks.settings = [{ key: "worktree_branch", value: RENAMED }];
    rerender();
    expect(result.current?.branch).toBe(RENAMED);
  });

  it("hands the same object to a re-render that changes nothing", () => {
    mocks.settings = [{ key: "worktree_branch", value: RENAMED }];
    const { result, rerender } = renderHook(() => useWorktreeSetup(input));
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });
});
