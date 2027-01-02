import type { GitStatusSnapshot } from "@/api/generated";

export interface GitUpdateSource {
  branch: string;
  ahead: number;
  behind: number;
  kind: "upstream" | "target";
  resolved: boolean;
}

/** `origin/main` as this machine's branch: `main`. */
export function localTargetBranchName(targetBranch: string): string {
  return targetBranch.startsWith("origin/") ? targetBranch.slice("origin/".length) : targetBranch;
}

/** Where Update takes its commits from: the branch's own remote, else its target. */
export function resolveGitUpdateSource(snapshot: GitStatusSnapshot): GitUpdateSource {
  if (snapshot.update_target_branch) {
    return {
      branch: snapshot.update_target_branch,
      ahead: snapshot.ahead_of_update_target ?? 0,
      behind: snapshot.behind_update_target ?? 0,
      kind: snapshot.update_target_branch === snapshot.target_branch ? "target" : "upstream",
      resolved: snapshot.update_target_resolved === true,
    };
  }
  if (snapshot.behind_remote > 0) {
    return {
      branch: "@{upstream}",
      ahead: snapshot.ahead_of_remote,
      behind: snapshot.behind_remote,
      kind: "upstream",
      resolved: true,
    };
  }
  return {
    branch: snapshot.target_branch,
    ahead: snapshot.ahead_of_target,
    behind: snapshot.behind_target ?? 0,
    kind: "target",
    resolved: snapshot.target_resolved === true,
  };
}
