import type { UiTranslator } from "@/lib/i18n/ui";

/**
 * Whether the host calls it a merge request. The backend ships the noun, as
 * `pr_label` ("Merge request") or inside `action_label` ("Open merge request").
 */
function isMergeRequest(hostLabel: string | null | undefined): boolean {
  return hostLabel?.toLowerCase().includes("merge request") ?? false;
}

export function createProposalLabel(hostLabel: string | null | undefined, t: UiTranslator): string {
  return isMergeRequest(hostLabel)
    ? t("workspace.git.createPullRequest.createMergeRequest", "Create merge request")
    : t("workspace.git.createPullRequest.createPullRequest", "Create pull request");
}

export function proposalCreatedLabel(hostLabel: string, number: number, t: UiTranslator): string {
  return isMergeRequest(hostLabel)
    ? t(
        "workspace.git.createPullRequest.mergeRequestCreated",
        "Merge request #{{number}} created",
        {
          number,
        },
      )
    : t("workspace.git.createPullRequest.pullRequestCreated", "Pull request #{{number}} created", {
        number,
      });
}

export function proposalExistsLabel(hostLabel: string, number: number, t: UiTranslator): string {
  return isMergeRequest(hostLabel)
    ? t(
        "workspace.git.createPullRequest.mergeRequestExists",
        "This branch already has merge request #{{number}}",
        { number },
      )
    : t(
        "workspace.git.createPullRequest.pullRequestExists",
        "This branch already has pull request #{{number}}",
        { number },
      );
}
