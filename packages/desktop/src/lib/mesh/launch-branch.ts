import type { LaunchBranch } from "@/api/generated";
import { translateUi } from "@/lib/i18n/ui";
import type { CloneFailureText } from "@/lib/project-clone";
import type { ResolvedWorktreeChoice } from "@/lib/worktree-mode";

/**
 * What the first prompt of a conversation started on another machine makes
 * there, for that machine to check before it creates the conversation
 * (`launch_branch` of `POST /api/features`). Nothing is fetched for it: a
 * base must already be there.
 */
export function launchBranchFor(choice: ResolvedWorktreeChoice): LaunchBranch {
  switch (choice.backendMode) {
    case "skip":
      return { kind: "project_folder" };
    case "reuse":
      return { kind: "branch_worktree" };
    case "project_branch":
      return { kind: "project_branch", base: choice.base };
    case "new":
      return { kind: "new_worktree", base: choice.baseBranch };
  }
}

/**
 * Another machine refused a launch before making anything there, because
 * what its first prompt makes cannot be made there (`docs/MESH.md`): what to
 * tell the user, by the refusal's code; null for any other code. A composer
 * start and a queued launch read the same codes.
 */
export function placementRefusalText(code: string | null | undefined): CloneFailureText | null {
  switch (code) {
    case "MESH_PROJECT_FOLDER_MISSING":
      return {
        title: translateUi(
          "mesh.start.error.projectFolderMissing",
          "The project's folder is gone on that machine",
        ),
        hint: translateUi(
          "mesh.start.hint.projectFolderMissing",
          "Nothing was created there. Put the folder back, or remove the project there so it is cloned again.",
        ),
      };
    case "MESH_BASE_UNRESOLVED":
      return {
        title: translateUi(
          "mesh.start.error.baseUnresolved",
          "The base branch is not on that machine",
        ),
        hint: translateUi(
          "mesh.start.hint.baseUnresolved",
          "Nothing was created there. Fetch or create the branch on that machine, or pick another base.",
        ),
      };
    case "MESH_PROJECT_NO_COMMIT":
      return {
        title: translateUi(
          "mesh.start.error.projectNoCommit",
          "The project has no commit on that machine",
        ),
        hint: translateUi(
          "mesh.start.hint.projectNoCommit",
          "Nothing was created there. Push a first commit, or start in the project's folder.",
        ),
      };
    default:
      return worktreeRefusalText(code);
  }
}

function worktreeRefusalText(code: string | null | undefined): CloneFailureText | null {
  switch (code) {
    case "MESH_BRANCH_CHECKED_OUT":
      return {
        title: translateUi(
          "mesh.start.error.branchCheckedOut",
          "The branch is checked out in the project's folder on that machine",
        ),
        hint: translateUi(
          "mesh.start.hint.branchCheckedOut",
          "Nothing was created there. Switch that folder to another branch, or start on a new branch.",
        ),
      };
    case "MESH_WORKTREE_PATH_TAKEN":
      return {
        title: translateUi(
          "mesh.start.error.worktreePathTaken",
          "The folder for this branch's worktree is taken on that machine",
        ),
        hint: translateUi(
          "mesh.start.hint.worktreePathTaken",
          "Nothing was created there. Move that folder away, or run git worktree prune there, then retry.",
        ),
      };
    case "MESH_WORKTREE_MISSING":
      return {
        title: translateUi(
          "mesh.start.error.worktreeMissing",
          "The branch's worktree was deleted on that machine",
        ),
        hint: translateUi(
          "mesh.start.hint.worktreeMissing",
          "Nothing was created there. Run git worktree prune in the project there, then retry.",
        ),
      };
    default:
      return null;
  }
}
