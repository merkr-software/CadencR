import type { ReactElement } from "react";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ProjectGit } from "@/hooks/useProjectGit";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";

/** Replaces Git-only controls. Only a failed lookup offers a retry. */
export function ProjectGitNotice({ git }: { git: ProjectGit }): ReactElement {
  const { t } = useUiTranslation();
  if (git.error) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
        {apiErrorMessage(
          git.error,
          t("workspace.git.status.failedToLoad", "Failed to load Git status"),
        )}
        <Button size="sm" variant="outline" onClick={git.retry}>
          {t("common.retry", "Retry")}
        </Button>
      </div>
    );
  }
  return (
    <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      {git.hasGit === undefined ? (
        <Loader2Icon
          className="size-4 animate-spin"
          aria-label={t("schedules.launch.loadingBranchOptions", "Loading branch options")}
        />
      ) : git.hasGit ? (
        t("workspace.git.beforeFirstCommit", "Worktrees are available after the first commit.")
      ) : (
        t("workspace.git.plainFolder", "This folder doesn’t use Git.")
      )}
    </div>
  );
}

/** A saved working copy choice must be changed explicitly before running in place. */
export function ProjectFolderChoice({
  git,
  onChoose,
  pending = false,
}: {
  git: ProjectGit;
  onChoose: () => void;
  pending?: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm text-muted-foreground">
      <ProjectGitNotice git={git} />
      <span>{t("workspace.git.status.worktreeUnavailable", "Worktree unavailable")}</span>
      <Button size="sm" variant="outline" onClick={onChoose} disabled={pending}>
        {t("project.location.useFolder", "Use this folder")}
      </Button>
    </div>
  );
}
