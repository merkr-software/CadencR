import { beforeEach, describe, expect, it } from "vitest";
import type { GitStatusSnapshot } from "@/api/generated";
import { WORKTREE_UNAVAILABLE } from "@/lib/api-errors";
import { selectGitDisplayStatus, selectGitStatus, useGitStatusStore } from "./useGitStatusStore";

const snapshot: GitStatusSnapshot = {
  feature_id: 7,
  current_branch: "feature/x",
  target_branch: "main",
  uncommitted_count: 1,
  staged_count: 0,
  unstaged_count: 1,
  untracked_count: 0,
  ahead_of_remote: 1,
  behind_remote: 0,
  ahead_of_target: 1,
  has_remote: true,
  host: null,
  compare_url: null,
  action_label: null,
  shared_with: [],
  computed_at: 1,
};

const live = (): GitStatusSnapshot | undefined => selectGitStatus(7)(useGitStatusStore.getState());
const shown = (): GitStatusSnapshot | undefined =>
  selectGitDisplayStatus(7)(useGitStatusStore.getState());

/** The status a conversation had, then hidden: its subscription ended. */
function hidden(): void {
  const git = useGitStatusStore.getState();
  git.setStatus(snapshot, null);
  git.discardSnapshot(7);
}

describe("the status a conversation shown again keeps for display", () => {
  beforeEach(() => useGitStatusStore.setState(useGitStatusStore.getInitialState()));

  it("is drawn, never acted on, until its checkout answers", () => {
    hidden();
    useGitStatusStore.getState().setSubscription(7, "pending");
    expect(live()).toBeUndefined();
    expect(shown()).toEqual(snapshot);

    const fresh = { ...snapshot, uncommitted_count: 0, unstaged_count: 0, computed_at: 2 };
    useGitStatusStore.getState().setStatus(fresh, null);
    expect(live()).toEqual(fresh);
    expect(shown()).toEqual(fresh);
    expect(useGitStatusStore.getState().retainedByFeature[7]).toBeUndefined();
  });

  it("is kept when the checkout subscribes again over a live snapshot", () => {
    useGitStatusStore.getState().setStatus(snapshot, null);
    useGitStatusStore.getState().setSubscription(7, "pending");
    expect(live()).toBeUndefined();
    expect(shown()).toEqual(snapshot);
  });

  it("is dropped for a new checkout", () => {
    hidden();
    useGitStatusStore.getState().bumpWatcherEpoch(7);
    expect(shown()).toBeUndefined();
  });

  it("is not taken from a checkout re-bound on screen", () => {
    useGitStatusStore.getState().setStatus(snapshot, null);
    useGitStatusStore.getState().bumpWatcherEpoch(7);
    useGitStatusStore.getState().setSubscription(7, "pending");
    expect(live()).toBeUndefined();
    expect(shown()).toBeUndefined();
  });

  it("gives way to a status failure", () => {
    hidden();
    useGitStatusStore.getState().setStatusError({ feature_id: 7, error: "Corrupt index" });
    expect(shown()).toBeUndefined();
    hidden();
    useGitStatusStore
      .getState()
      .setStatusError({ feature_id: 7, error: "gone", code: WORKTREE_UNAVAILABLE });
    expect(shown()).toBeUndefined();
  });

  it("goes with the conversation's status", () => {
    hidden();
    useGitStatusStore.getState().clearStatus(7);
    expect(shown()).toBeUndefined();
  });
});
