import type { GitStatusSnapshot } from "@/api/generated";
import type { UiTranslator } from "@/lib/i18n/ui";
import { resolveGitUpdateSource } from "./gitUpdateSource";
import type { GitAction, PrimaryGitAction } from "./useGitAction";

function files(count: number, t: UiTranslator): string {
  return t("workspace.git.uncommittedFileRow.folderFiles", "{{count, number}} files", {
    count,
    defaultValue_one: "{{count, number}} file",
  });
}

function commits(count: number, t: UiTranslator): string {
  return t("workspace.git.createPullRequest.commitCount", "{{count, number}} commits", {
    count,
    defaultValue_one: "{{count, number}} commit",
  });
}

function updateDetail(snapshot: GitStatusSnapshot, t: UiTranslator): string {
  const { behind, branch, kind } = resolveGitUpdateSource(snapshot);
  // The upstream is the branch itself on its remote: naming it says nothing.
  if (kind === "upstream") return commits(behind, t);
  return t("workspace.git.actionDetails.commitsFrom", "{{count, number}} commits from {{branch}}", {
    count: behind,
    branch,
    defaultValue_one: "{{count, number}} commit from {{branch}}",
  });
}

/** What each action would act on, for the menus: said for the ones that can run. */
export function gitActionDetails(
  snapshot: GitStatusSnapshot,
  hasProposal: boolean,
  t: UiTranslator,
): Record<GitAction, string | null> {
  const changed = files(snapshot.uncommitted_count, t);
  const into = snapshot.target_branch
    ? t("workspace.git.actionDetails.into", "into {{branch}}", { branch: snapshot.target_branch })
    : null;
  return {
    commit: changed,
    stash: changed,
    update: updateDetail(snapshot, t),
    push: commits(snapshot.ahead_of_remote, t),
    pr: hasProposal ? null : into,
    merge: into,
  };
}

/** The number beside the primary action. */
export function gitActionCount(
  action: PrimaryGitAction | null,
  snapshot: GitStatusSnapshot,
): number {
  switch (action) {
    case "commit":
      return snapshot.uncommitted_count;
    case "push":
      return snapshot.ahead_of_remote;
    case "update":
      return resolveGitUpdateSource(snapshot).behind;
    default:
      return 0;
  }
}
