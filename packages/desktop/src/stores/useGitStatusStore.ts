/**
 * Per-feature git status store.
 *
 * Mirrors the `GitStatusSnapshot` envelopes the backend pushes on
 * `domain="git" action="status"` and `action="status_error"`. The store is the
 * single source of truth for live Git counts. HTTP stands in until the active
 * subscription has reported a status or calculation error (`useInitialGitStatus`).
 *
 * Consumers must read via the exported selectors (per
 * `frontend-performance.md` — never call the store hook without a selector).
 */
import { create } from "zustand";
import type { GitStatusSnapshot } from "@/api/generated";
import { WORKTREE_UNAVAILABLE } from "@/lib/api-errors";
import { gitStatusSnapshotsEqual } from "./git-status-snapshot-equal";

export interface GitStatusHealth {
  statusError?: string;
  statusErrorCode?: string;
  watcherError?: string;
}

interface GitStatusState {
  byFeature: Record<number, GitStatusSnapshot>;
  /**
   * The last snapshot of a checkout whose subscription ended (its conversation
   * was hidden, or it subscribes again), for display only, until a status or a
   * failure of that checkout arrives. A new checkout (`bumpWatcherEpoch`) drops
   * it with the live one, except when a conversation moves into the worktree
   * made for it (`keepShown`), and a workspace leaving the pool forgets it
   * (`dropRetained`). Read through `selectGitDisplayStatus`; anything that acts
   * on the status reads `byFeature`.
   */
  retainedByFeature: Record<number, GitStatusSnapshot>;
  healthByFeature: Record<number, GitStatusHealth>;
  subscriptionByFeature: Record<number, "pending" | "answered">;
  hydrationEpoch: Record<number, number>;
  /**
   * Per-feature counter the WS envelope handler bumps when a
   * `workflow/worktree.created` / `workflow/worktree.ready` event brings a
   * checkout the feature did not have. The `useGitStatusSubscription` hook
   * reads it as a dep to tear down the old WS subscription and re-subscribe:
   * the backend then re-resolves `worktree_path` and binds its `notify`
   * watcher to the new worktree. Otherwise the watcher stays bound to the path
   * resolvable at first subscribe (typically the project's, while the worktree
   * was being created), and the header never leaves the base branch.
   */
  watcherEpoch: Record<number, number>;
  hydrateStatus: (featureId: number, result: GitStatusSnapshot | string, code?: string) => void;
  setStatus: (snapshot: GitStatusSnapshot, watcherError?: string | null) => void;
  setStatusError: (
    params: { feature_id: number; error: string; code?: string },
    watcherError?: string | null,
  ) => void;
  setSubscription: (featureId: number, subscription?: "pending" | "answered") => void;
  bumpWatcherEpoch: (featureId: number, options?: { keepShown: boolean }) => void;
  discardSnapshot: (featureId: number) => void;
  dropRetained: (featureId: number) => void;
  clearStatus: (featureId: number) => void;
}

export const useGitStatusStore = create<GitStatusState>((set) => ({
  byFeature: {},
  retainedByFeature: {},
  healthByFeature: {},
  subscriptionByFeature: {},
  hydrationEpoch: {},
  watcherEpoch: {},

  hydrateStatus(featureId, result, code) {
    set((state) => {
      if (state.subscriptionByFeature[featureId] === "answered") return state;
      const watcherError = state.healthByFeature[featureId]?.watcherError;
      if (typeof result === "string") {
        return applyStatusFailure(state, featureId, {
          statusError: result,
          statusErrorCode: code,
          watcherError,
        });
      }
      if (result.feature_id !== featureId) return state;
      return updateSnapshot(state, result, { watcherError });
    });
  },

  setStatus(snapshot, watcherError) {
    set((state) => {
      const featureId = snapshot.feature_id;
      const health = liveHealth(state, featureId, watcherError);
      const current = state.byFeature[featureId];
      if (current && current.computed_at > snapshot.computed_at && watcherError !== undefined) {
        // An old scan can still acknowledge the current subscription's watch.
        return updateHealth(state, featureId, {
          ...health,
          statusError: state.healthByFeature[featureId]?.statusError,
          statusErrorCode: state.healthByFeature[featureId]?.statusErrorCode,
        });
      }
      return updateSnapshot(state, snapshot, health);
    });
  },

  setStatusError({ feature_id, error, code }, watcherError) {
    set((state) =>
      applyStatusFailure(state, feature_id, {
        ...liveHealth(state, feature_id, watcherError),
        statusError: error,
        statusErrorCode: code,
      }),
    );
  },

  setSubscription(featureId, subscription) {
    set((state) => {
      if (subscription === "pending") {
        return {
          ...retainSnapshot(state, featureId),
          subscriptionByFeature: { ...state.subscriptionByFeature, [featureId]: subscription },
        };
      }
      if (state.subscriptionByFeature[featureId] === subscription) return state;
      if (subscription) {
        return {
          hydrationEpoch: nextHydrationEpoch(state, featureId),
          subscriptionByFeature: { ...state.subscriptionByFeature, [featureId]: subscription },
        };
      }
      const { [featureId]: _ended, ...remaining } = state.subscriptionByFeature;
      return { subscriptionByFeature: remaining };
    });
  },

  discardSnapshot(featureId) {
    set((state) => resetHydration(state, featureId));
  },

  dropRetained(featureId) {
    set((state) => {
      const retainedByFeature = withoutKey(state.retainedByFeature, featureId);
      return retainedByFeature === state.retainedByFeature ? state : { retainedByFeature };
    });
  },

  bumpWatcherEpoch(featureId, { keepShown } = { keepShown: false }) {
    // The previous checkout's status is never acted on, and drawn only on request.
    set((state) => ({
      ...(keepShown
        ? retainSnapshot(state, featureId)
        : {
            byFeature: withoutKey(state.byFeature, featureId),
            retainedByFeature: withoutKey(state.retainedByFeature, featureId),
          }),
      watcherEpoch: {
        ...state.watcherEpoch,
        [featureId]: (state.watcherEpoch[featureId] ?? 0) + 1,
      },
    }));
  },

  clearStatus(featureId) {
    set((state) => ({
      byFeature: withoutKey(state.byFeature, featureId),
      retainedByFeature: withoutKey(state.retainedByFeature, featureId),
      healthByFeature: withoutKey(state.healthByFeature, featureId),
    }));
  },
}));

function withoutKey<T>(entries: Record<number, T>, featureId: number): Record<number, T> {
  if (!(featureId in entries)) return entries;
  const { [featureId]: _removed, ...remaining } = entries;
  return remaining;
}

function resetHydration(state: GitStatusState, featureId: number) {
  return {
    ...retainSnapshot(state, featureId),
    hydrationEpoch: nextHydrationEpoch(state, featureId),
  };
}

/** Ends a checkout's confirmed snapshot, keeping it for display (`retainedByFeature`). */
function retainSnapshot(
  state: GitStatusState,
  featureId: number,
): Pick<GitStatusState, "byFeature" | "retainedByFeature"> {
  const snapshot = state.byFeature[featureId];
  if (!snapshot) return { byFeature: state.byFeature, retainedByFeature: state.retainedByFeature };
  return {
    byFeature: withoutKey(state.byFeature, featureId),
    retainedByFeature: { ...state.retainedByFeature, [featureId]: snapshot },
  };
}

function nextHydrationEpoch(state: GitStatusState, featureId: number) {
  return { ...state.hydrationEpoch, [featureId]: (state.hydrationEpoch[featureId] ?? 0) + 1 };
}

function applyStatusFailure(
  state: GitStatusState,
  featureId: number,
  health: GitStatusHealth,
): GitStatusState {
  const next = updateHealth(state, featureId, health);
  const failed =
    health.statusError && next.retainedByFeature[featureId]
      ? { ...next, retainedByFeature: withoutKey(next.retainedByFeature, featureId) }
      : next;
  return health.statusErrorCode === WORKTREE_UNAVAILABLE && failed.byFeature[featureId]
    ? { ...failed, byFeature: withoutKey(failed.byFeature, featureId) }
    : failed;
}

function liveHealth(
  state: GitStatusState,
  featureId: number,
  watcherError: string | null | undefined,
): GitStatusHealth {
  return {
    watcherError:
      watcherError === undefined
        ? state.healthByFeature[featureId]?.watcherError
        : (watcherError ?? undefined),
  };
}

function updateHealth(
  state: GitStatusState,
  featureId: number,
  next: GitStatusHealth,
): GitStatusState {
  const previous = state.healthByFeature[featureId];
  if (
    previous?.statusError === next.statusError &&
    previous?.statusErrorCode === next.statusErrorCode &&
    previous?.watcherError === next.watcherError
  ) {
    return state;
  }
  if (!next.statusError && !next.watcherError) {
    const { [featureId]: _recovered, ...remaining } = state.healthByFeature;
    return { ...state, healthByFeature: remaining };
  }
  return { ...state, healthByFeature: { ...state.healthByFeature, [featureId]: next } };
}

function updateSnapshot(
  state: GitStatusState,
  snapshot: GitStatusSnapshot,
  health: GitStatusHealth,
): GitStatusState {
  const featureId = snapshot.feature_id;
  const previous = state.byFeature[featureId];
  if (previous && previous.computed_at > snapshot.computed_at) return state;
  const next = updateHealth(state, featureId, health);
  if (
    previous?.computed_at === snapshot.computed_at &&
    gitStatusSnapshotsEqual(previous, snapshot)
  ) {
    return next;
  }
  return {
    ...next,
    byFeature: { ...next.byFeature, [featureId]: snapshot },
    retainedByFeature: withoutKey(next.retainedByFeature, featureId),
  };
}

/** Narrow selector: snapshot for one feature. Stable reference until the
 *  backend pushes a new snapshot for this feature. */
export function selectGitStatus(
  featureId: number | null | undefined,
): (state: GitStatusState) => GitStatusSnapshot | undefined {
  return (state) => (featureId == null ? undefined : state.byFeature[featureId]);
}

/**
 * The snapshot to draw: the live one, else the one kept from the checkout's
 * previous subscription while the new one has not answered (a conversation
 * shown again). Display only: what acts on the status reads `selectGitStatus`.
 */
export function selectGitDisplayStatus(
  featureId: number | null | undefined,
): (state: GitStatusState) => GitStatusSnapshot | undefined {
  return (state) =>
    featureId == null
      ? undefined
      : (state.byFeature[featureId] ?? state.retainedByFeature[featureId]);
}

/** Narrow selector for the one status field that drives Git diff query params.
 *  A fresh watcher snapshot gets a new `computed_at` on every file change; Git
 *  panel consumers that only need the target branch must not re-render for it. */
export function selectGitTargetBranch(
  featureId: number | null | undefined,
): (state: GitStatusState) => string | undefined {
  return (state) => (featureId == null ? undefined : state.byFeature[featureId]?.target_branch);
}

/** The target branch when the snapshot reports it resolves to no commit — an
 *  implicit `main` in a repository without one — else `undefined`. The service
 *  omits `target_resolved` when it is false, so only `true` means resolved. */
export function selectGitMissingTargetBranch(
  featureId: number | null | undefined,
): (state: GitStatusState) => string | undefined {
  return (state) => {
    const snapshot = featureId == null ? undefined : state.byFeature[featureId];
    return snapshot?.current_branch && snapshot.target_resolved !== true
      ? snapshot.target_branch
      : undefined;
  };
}

/**
 * Narrow selectors for the two counts the Git sub-tab strip badges. Both return
 * a number, so a watcher snapshot that only moved `computed_at` re-renders
 * nothing — which is the whole reason these exist rather than `selectGitStatus`.
 */
export function selectGitUncommittedCount(
  featureId: number | null | undefined,
): (state: GitStatusState) => number | undefined {
  return (state) => (featureId == null ? undefined : state.byFeature[featureId]?.uncommitted_count);
}

export function selectGitConflictCount(
  featureId: number | null | undefined,
): (state: GitStatusState) => number {
  return (state) => (featureId == null ? 0 : (state.byFeature[featureId]?.conflict_count ?? 0));
}

/** Narrow selector for the checked-out branch shown in branch-aware Git views. */
export function selectGitCurrentBranch(
  featureId: number | null | undefined,
): (state: GitStatusState) => string | undefined {
  return (state) => (featureId == null ? undefined : state.byFeature[featureId]?.current_branch);
}

/** Narrow selectors for the branch's standing against its remote; `undefined`
 *  before the first snapshot. (`has_remote` is not consulted: it means "a
 *  forge host was recognized", and a push works without one.) */
export function selectGitAheadOfRemote(
  featureId: number | null | undefined,
): (state: GitStatusState) => number | undefined {
  return (state) => (featureId == null ? undefined : state.byFeature[featureId]?.ahead_of_remote);
}

export function selectGitBehindRemote(
  featureId: number | null | undefined,
): (state: GitStatusState) => number | undefined {
  return (state) => (featureId == null ? undefined : state.byFeature[featureId]?.behind_remote);
}

/** Only subscription replies can clear a watcher setup failure. */
export function selectGitStatusHealth(
  featureId: number | null | undefined,
): (state: GitStatusState) => GitStatusHealth | undefined {
  return (state) => (featureId == null ? undefined : state.healthByFeature[featureId]);
}

export function selectGitWorktreeError(
  featureId: number,
): (state: GitStatusState) => string | undefined {
  return (state) => {
    const health = state.healthByFeature[featureId];
    return health?.statusErrorCode === WORKTREE_UNAVAILABLE ? health.statusError : undefined;
  };
}

export function selectGitCheckoutPending(featureId: number): (state: GitStatusState) => boolean {
  return (state) =>
    !state.byFeature[featureId] &&
    !state.healthByFeature[featureId]?.statusError &&
    (state.subscriptionByFeature[featureId] === "pending" ||
      state.hydrationEpoch[featureId] != null);
}

/**
 * Whether the checkout of the conversation on screen answered and can be read.
 * Its first answer renews what was read before (`renewGitCheckoutQueries`), so
 * a query asked for sooner is asked for twice.
 */
export function selectGitCheckoutReadable(
  featureId: number | null | undefined,
): (state: GitStatusState) => boolean {
  return (state) => {
    if (featureId == null) return false;
    if (state.byFeature[featureId]) return true;
    const health = state.healthByFeature[featureId];
    return !!health?.statusError && health.statusErrorCode !== WORKTREE_UNAVAILABLE;
  };
}

/** Narrow selector: WS-watcher epoch counter for one feature. Bumped by the
 *  envelope handler when `worktree.created`/`worktree.ready` bring a new
 *  checkout, so the subscription hook can re-issue subscribe and force the
 *  backend to re-resolve `worktree_path`. */
export function selectGitWatcherEpoch(
  featureId: number | null | undefined,
): (state: GitStatusState) => number {
  return (state) => (featureId == null ? 0 : (state.watcherEpoch[featureId] ?? 0));
}
