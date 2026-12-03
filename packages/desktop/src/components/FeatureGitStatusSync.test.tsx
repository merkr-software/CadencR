import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AxiosError, AxiosHeaders } from "axios";
import { act, createTestQueryClient, render, waitFor } from "@/test-utils";
import {
  WorkspaceActivityProvider,
  createWorkspaceActivity,
  type WorkspaceActivityController,
} from "@/components/workspace-pool/workspace-activity";
import { getGetGitStatusQueryKey, type GitStatusSnapshot } from "@/api/generated";
import { useGitStatusStore } from "@/stores/useGitStatusStore";
import { useSessionStatusStore } from "@/stores/session-status-store";
import { FeatureGitStatusSync } from "./FeatureGitStatusSync";

const getGitStatus = vi.hoisted(() => vi.fn<() => Promise<GitStatusSnapshot>>());
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  getGitStatus,
}));

/** A busy app: the transition that settles a hidden workspace never gets to commit. */
const transitions = vi.hoisted(() => ({ stuck: false }));
vi.mock("@/components/workspace-pool/workspace-activity", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/components/workspace-pool/workspace-activity")>();
  return {
    ...original,
    useSettledWorkspaceActive: () => original.useSettledWorkspaceActive() || transitions.stuck,
  };
});

const checkoutSnapshot: GitStatusSnapshot = {
  feature_id: 7,
  computed_at: 1,
  current_branch: "topic",
  target_branch: "main",
  target_resolved: true,
  uncommitted_count: 1,
  staged_count: 0,
  unstaged_count: 0,
  untracked_count: 1,
  ahead_of_remote: 0,
  behind_remote: 0,
  ahead_of_target: 0,
  has_remote: false,
};

function mountGitStatus(
  client = createTestQueryClient(),
  activity = createWorkspaceActivity(true),
) {
  const tree = (enabled: boolean) => (
    <WorkspaceActivityProvider value={activity}>
      <FeatureGitStatusSync featureId={7} enabled={enabled} />
    </WorkspaceActivityProvider>
  );
  const view = render(tree(true), { queryClient: client });
  return { setEnabled: (enabled: boolean) => view.rerender(tree(enabled)) };
}

function resetGit(): void {
  transitions.stuck = false;
  getGitStatus.mockReset();
  useGitStatusStore.setState(useGitStatusStore.getInitialState());
  useSessionStatusStore.setState(useSessionStatusStore.getInitialState());
}

describe("FeatureGitStatusSync hydration", () => {
  afterEach(resetGit);

  it("surfaces the initial HTTP failure on the right feature", async () => {
    getGitStatus.mockRejectedValue(new Error("Cannot read Git status"));
    mountGitStatus();
    await waitFor(() => {
      const { healthByFeature } = useGitStatusStore.getState();
      expect(healthByFeature[7]).toMatchObject({ statusError: "Cannot read Git status" });
      expect(healthByFeature[1]).toBeUndefined();
    });
  });

  it("does not hydrate cached project status when a feature is reopened during an outage", async () => {
    const client = createTestQueryClient();
    const queryKey = getGetGitStatusQueryKey({ feature_id: 7 });
    client.setQueryData(queryKey, { ...checkoutSnapshot, current_branch: "main" });
    getGitStatus.mockRejectedValueOnce(
      new AxiosError("Conflict", "ERR_BAD_REQUEST", undefined, undefined, {
        status: 409,
        statusText: "Conflict",
        headers: {},
        config: { headers: new AxiosHeaders() },
        data: {
          code: "WORKTREE_UNAVAILABLE",
          error: "The feature's worktree is no longer available",
        },
      }),
    );
    mountGitStatus(client);
    expect(useGitStatusStore.getState().byFeature[7]).toBeUndefined();
    await waitFor(() =>
      expect(useGitStatusStore.getState().healthByFeature[7]?.statusErrorCode).toBe(
        "WORKTREE_UNAVAILABLE",
      ),
    );

    getGitStatus.mockResolvedValueOnce(checkoutSnapshot);
    await act(async () => {
      await client.refetchQueries({ queryKey });
    });
    expect(useGitStatusStore.getState().byFeature[7]?.current_branch).toBe("topic");
    expect(useGitStatusStore.getState().healthByFeature[7]).toBeUndefined();
  });

  it("discards an in-flight HTTP success overtaken by a worktree outage", async () => {
    let resolveStatus!: (status: GitStatusSnapshot) => void;
    getGitStatus.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveStatus = resolve;
      }),
    );
    const client = createTestQueryClient();
    const queryKey = getGetGitStatusQueryKey({ feature_id: 7 });
    mountGitStatus(client);
    await waitFor(() => expect(getGitStatus).toHaveBeenCalledTimes(1));
    act(() =>
      useGitStatusStore.getState().setStatusError({
        feature_id: 7,
        code: "WORKTREE_UNAVAILABLE",
        error: "The feature's worktree is no longer available",
      }),
    );
    await act(async () => resolveStatus(checkoutSnapshot));
    await waitFor(() => expect(client.getQueryData(queryKey)).toEqual(checkoutSnapshot));
    expect(useGitStatusStore.getState().byFeature[7]).toBeUndefined();
    expect(useGitStatusStore.getState().healthByFeature[7]?.statusErrorCode).toBe(
      "WORKTREE_UNAVAILABLE",
    );
  });

  it("lets HTTP settle the status when the WebSocket drops before its first answer", async () => {
    let resolveStatus!: (status: GitStatusSnapshot) => void;
    getGitStatus.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveStatus = resolve;
      }),
    );
    mountGitStatus();
    await waitFor(() => expect(getGitStatus).toHaveBeenCalledTimes(1));
    const git = useGitStatusStore.getState();
    act(() => {
      git.setSubscription(7, "pending");
      git.setSubscription(7);
    });
    await act(async () => resolveStatus(checkoutSnapshot));
    await waitFor(() =>
      expect(useGitStatusStore.getState().byFeature[7]).toEqual(checkoutSnapshot),
    );
  });

  it("starts a fresh probe after reopening during a previous HTTP request", async () => {
    let oldResolve!: (status: GitStatusSnapshot) => void;
    getGitStatus
      .mockReturnValueOnce(
        new Promise((resolve) => {
          oldResolve = resolve;
        }),
      )
      .mockResolvedValueOnce(checkoutSnapshot);
    const activity = createWorkspaceActivity(true);
    mountGitStatus(createTestQueryClient(), activity);
    await waitFor(() => expect(getGitStatus).toHaveBeenCalledTimes(1));
    act(() => {
      activity.set(false);
      activity.set(true);
    });
    await waitFor(() =>
      expect(useGitStatusStore.getState().byFeature[7]).toEqual(checkoutSnapshot),
    );
    await act(async () => oldResolve({ ...checkoutSnapshot, current_branch: "main" }));
    expect(useGitStatusStore.getState().byFeature[7]?.current_branch).toBe("topic");
  });
});

describe("FeatureGitStatusSync HTTP requests of a pooled workspace", () => {
  /** Past the wait for a late live answer. */
  const LATE_MS = 600;
  let activity: WorkspaceActivityController;
  let setEnabled: (enabled: boolean) => void;

  const git = () => useGitStatusStore.getState();
  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const show = async (shown: boolean) => {
    await act(async () => activity.set(shown));
    await advance(20);
  };
  const answerLive = () =>
    act(() => {
      git().setSubscription(7, "answered");
      git().setStatus(checkoutSnapshot, null);
    });

  beforeEach(async () => {
    vi.useFakeTimers();
    getGitStatus.mockImplementation(() => new Promise(() => {}));
    useSessionStatusStore.setState({
      isConnected: true,
      subscribeGitStatus: (featureId) => {
        git().setSubscription(featureId, "pending");
        return () => git().setSubscription(featureId);
      },
    });
    activity = createWorkspaceActivity(true);
    ({ setEnabled } = mountGitStatus(createTestQueryClient(), activity));
    await advance(20);
  });
  afterEach(() => {
    vi.useRealTimers();
    resetGit();
  });

  it("asks at once when a conversation is first opened, without waiting for the live answer", () => {
    expect(getGitStatus).toHaveBeenCalledTimes(1);
  });

  it("asks nothing for the conversation being left", async () => {
    answerLive();
    getGitStatus.mockClear();
    await show(false);
    await advance(LATE_MS);
    expect(getGitStatus).not.toHaveBeenCalled();
  });

  it("leaves a conversation shown again to its live subscription", async () => {
    answerLive();
    getGitStatus.mockClear();
    await show(false);
    await show(true);
    answerLive();
    await advance(LATE_MS);
    expect(getGitStatus).not.toHaveBeenCalled();
    expect(git().byFeature[7]).toEqual(checkoutSnapshot);
  });

  it("falls back to HTTP when the live answer is late", async () => {
    answerLive();
    await show(false);
    getGitStatus.mockReset().mockResolvedValue({ ...checkoutSnapshot, current_branch: "late" });
    await show(true);
    expect(git().byFeature[7]).toBeUndefined();
    await advance(LATE_MS);
    expect(getGitStatus).toHaveBeenCalledTimes(1);
    expect(git().byFeature[7]?.current_branch).toBe("late");
  });

  it("waits again for each return, and forgets the fallback of one left early", async () => {
    answerLive();
    await show(false);
    getGitStatus.mockClear();
    await show(true);
    await advance(300);
    await show(false);
    await advance(LATE_MS);
    await show(true);
    await advance(300);
    expect(getGitStatus).not.toHaveBeenCalled();
    await advance(LATE_MS);
    expect(getGitStatus).toHaveBeenCalledTimes(1);
  });

  it("asks at once when the socket drops before the live answer", async () => {
    answerLive();
    await show(false);
    getGitStatus.mockClear();
    await show(true);
    act(() => {
      git().setSubscription(7);
      useSessionStatusStore.setState({ isConnected: false });
    });
    await advance(20);
    expect(getGitStatus).toHaveBeenCalledTimes(1);
  });

  it("asks at once when a conversation is shown again without a socket", async () => {
    answerLive();
    await show(false);
    getGitStatus.mockClear();
    act(() => useSessionStatusStore.setState({ isConnected: false }));
    await show(true);
    expect(getGitStatus).toHaveBeenCalledTimes(1);
  });

  it("drops a fallback the live answer overtook", async () => {
    let resolveLate!: (status: GitStatusSnapshot) => void;
    answerLive();
    await show(false);
    getGitStatus.mockReset().mockReturnValue(
      new Promise((resolve) => {
        resolveLate = resolve;
      }),
    );
    await show(true);
    await advance(LATE_MS);
    expect(getGitStatus).toHaveBeenCalledTimes(1);
    answerLive();
    await act(async () => resolveLate({ ...checkoutSnapshot, current_branch: "late" }));
    expect(git().byFeature[7]).toEqual(checkoutSnapshot);
  });

  it("asks once, at once, for a live retry", async () => {
    answerLive();
    await show(false);
    await show(true);
    answerLive();
    await advance(LATE_MS);
    getGitStatus.mockClear();
    act(() => git().bumpWatcherEpoch(7));
    await advance(20);
    expect(getGitStatus).toHaveBeenCalledTimes(1);
    await advance(LATE_MS);
    expect(getGitStatus).toHaveBeenCalledTimes(1);
  });

  describe("after its Git work closed while hidden", () => {
    beforeEach(async () => {
      answerLive();
      await show(false);
      setEnabled(false);
      await advance(LATE_MS);
      getGitStatus.mockClear();
    });

    it("asks nothing until the work reopens", async () => {
      await show(true);
      await advance(LATE_MS);
      expect(getGitStatus).not.toHaveBeenCalled();
    });

    // The service dropped its watcher too: the live answer is as slow as a first one.
    it.each([
      ["after it is shown (agent tab)", false],
      ["as it is shown (Git tab)", true],
    ])("asks at once when the work reopens %s", async (_when, reopensFirst) => {
      if (reopensFirst) setEnabled(true);
      await show(true);
      if (!reopensFirst) setEnabled(true);
      await advance(20);
      expect(getGitStatus).toHaveBeenCalledTimes(1);
      await advance(LATE_MS);
      expect(getGitStatus).toHaveBeenCalledTimes(1);
    });
  });

  describe("while the app is too busy to settle a hidden workspace", () => {
    beforeEach(async () => {
      answerLive();
      transitions.stuck = true;
      await show(false);
      getGitStatus.mockClear();
    });

    it("waits the whole time again after a wait cut short", async () => {
      await show(true);
      await advance(450);
      await show(false);
      await advance(200);
      await show(true);
      await advance(400);
      expect(getGitStatus).not.toHaveBeenCalled();
      await advance(200);
      expect(getGitStatus).toHaveBeenCalledTimes(1);
    });

    it("asks at once when shown again without a socket", async () => {
      act(() => useSessionStatusStore.setState({ isConnected: false }));
      await show(true);
      expect(getGitStatus).toHaveBeenCalledTimes(1);
    });

    it("leaves a conversation to its live subscription even when that one starts last", async () => {
      await show(true);
      // A reconnect or retry re-registers the subscription behind this hook.
      act(() => git().bumpWatcherEpoch(7));
      answerLive();
      await advance(LATE_MS);
      getGitStatus.mockClear();
      await show(false);
      await show(true);
      answerLive();
      await advance(LATE_MS);
      expect(getGitStatus).not.toHaveBeenCalled();
    });
  });
});
