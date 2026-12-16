import { useUiTranslation } from "@/lib/i18n/ui";
import { type ReactElement } from "react";
import { ProjectFolderChoice, ProjectGitNotice } from "@/components/ProjectGitNotice";
import type { ProjectGit } from "@/hooks/useProjectGit";
import type { ScheduleTarget } from "@/api/generated";
import { LaunchManifest } from "@/components/composer/LaunchManifest";
import { Skeleton } from "@/components/ui/skeleton";
import {
  applyScheduleWorktree,
  scheduleWorktreeBranch,
  scheduleWorktreeMode,
  SCHEDULE_WORKTREE_MODES,
} from "@/lib/schedules/worktree";
import type { WorktreeMode } from "@/lib/worktree-mode";

/**
 * A scheduled run never checks a branch out, so "On branch <something else>"
 * can't be honored. Picking another branch there means the user wants the run
 * to happen on it — which for a schedule means a worktree.
 */
function branchMode(mode: WorktreeMode, branch: string | null): WorktreeMode {
  return mode === "on_branch" && branch != null ? "branch_worktree" : mode;
}

/**
 * The session composer's launch line — "Runs in [New worktree] from [main]" —
 * driven from the schedule target. Like a first prompt's, it opens the card:
 * where each run writes code is the heaviest choice a schedule makes.
 */
export function ScheduleLaunchManifest({
  git,
  target,
  onChange,
  projectPath,
}: {
  git: ProjectGit;
  target: ScheduleTarget;
  onChange: (next: ScheduleTarget) => void;
  /** Gates "reuse worktree" for the branch already checked out there. */
  projectPath?: string;
}): ReactElement {
  const { t } = useUiTranslation();
  const projectId = target.project_id ?? undefined;
  const defaultBranch = git.branch;
  const mode = scheduleWorktreeMode(target);
  const selectedBranch = scheduleWorktreeBranch(target);

  // Every choice this line offers is phrased against the project's current
  // branch, and picking one before it arrives writes the wrong base branch onto
  // the target. Wait for it rather than offering a decision built on a blank.
  if (projectId != null && git.hasGit === undefined && !git.error) {
    return (
      <div className="mx-1.5 border-b border-border/60 px-1.5 py-2">
        <Skeleton
          className="h-6 w-56 rounded-md"
          aria-busy="true"
          aria-label={t("schedules.launch.loadingBranchOptions", "Loading branch options")}
        />
      </div>
    );
  }

  if (git.hasGit !== undefined && !defaultBranch && mode !== "on_branch") {
    return (
      <ProjectFolderChoice
        git={git}
        onChoose={() => onChange(applyScheduleWorktree(target, "on_branch", null, undefined))}
      />
    );
  }
  if (projectId != null && !defaultBranch) {
    return (
      <div className="px-3 py-2">
        <ProjectGitNotice git={git} />
      </div>
    );
  }
  return (
    <LaunchManifest
      worktreeProjectId={projectId}
      worktreeDefaultBranch={defaultBranch}
      worktreeProjectPath={projectPath}
      worktreeMode={mode}
      onWorktreeModeChange={(next) =>
        onChange(applyScheduleWorktree(target, next, selectedBranch, defaultBranch))
      }
      worktreeSelectedBranch={selectedBranch}
      onWorktreeBranchChange={(next) =>
        onChange(applyScheduleWorktree(target, branchMode(mode, next), next, defaultBranch))
      }
      worktreeModes={SCHEDULE_WORKTREE_MODES}
      // The editor renders outside `FeatureLayoutContext`, so the "agent" scope
      // gate can't hold the cycle key — it would answer from anywhere.
      enableModeShortcut={false}
    />
  );
}
