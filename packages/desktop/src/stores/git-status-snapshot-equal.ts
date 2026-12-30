import type { GitStatusSnapshot } from "@/api/generated";

/** Whether two snapshots say the same thing (their `computed_at` aside). */
export function gitStatusSnapshotsEqual(a: GitStatusSnapshot, b: GitStatusSnapshot): boolean {
  return (
    sameCheckout(a, b) &&
    a.target_branch === b.target_branch &&
    a.uncommitted_count === b.uncommitted_count &&
    a.staged_count === b.staged_count &&
    a.unstaged_count === b.unstaged_count &&
    a.untracked_count === b.untracked_count &&
    a.ahead_of_remote === b.ahead_of_remote &&
    a.behind_remote === b.behind_remote &&
    a.ahead_of_target === b.ahead_of_target &&
    a.behind_target === b.behind_target &&
    a.target_resolved === b.target_resolved &&
    a.update_target_branch === b.update_target_branch &&
    a.ahead_of_update_target === b.ahead_of_update_target &&
    a.behind_update_target === b.behind_update_target &&
    a.update_target_resolved === b.update_target_resolved &&
    a.conflict_count === b.conflict_count &&
    a.operation === b.operation &&
    a.has_remote === b.has_remote &&
    a.host === b.host &&
    a.compare_url === b.compare_url &&
    a.action_label === b.action_label &&
    sharedFeaturesEqual(a.shared_with, b.shared_with)
  );
}

function sameCheckout(a: GitStatusSnapshot, b: GitStatusSnapshot): boolean {
  return (
    a.feature_id === b.feature_id &&
    a.current_branch === b.current_branch &&
    a.head_sha === b.head_sha
  );
}

function sharedFeaturesEqual(
  a: GitStatusSnapshot["shared_with"],
  b: GitStatusSnapshot["shared_with"],
): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  return left.every((entry, index) => {
    const other = right[index];
    return other != null && entry.feature_id === other.feature_id && entry.title === other.title;
  });
}
