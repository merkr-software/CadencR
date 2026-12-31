import type { GitStatusSnapshot } from "@/api/generated";

/** A clean branch, three commits ahead of its target and pushed. */
export function gitStatus(overrides: Partial<GitStatusSnapshot> = {}): GitStatusSnapshot {
  return {
    feature_id: 1,
    ahead_of_remote: 0,
    ahead_of_target: 3,
    behind_remote: 0,
    computed_at: 1,
    current_branch: "feature/retry",
    has_remote: true,
    head_sha: "abc123",
    staged_count: 0,
    target_branch: "main",
    target_resolved: true,
    uncommitted_count: 0,
    unstaged_count: 0,
    untracked_count: 0,
    ...overrides,
  };
}
