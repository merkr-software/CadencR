import { useContext, type ReactElement } from "react";
import { LAUNCH_SENTENCE_CLASS } from "@/components/agent-session/meta-bar-chip-styles";
import type { AgentSessionProps } from "@/components/agent-session/types";
import { ProjectLead } from "@/components/composer/LaunchManifest";
import { MachineLaunchManifest } from "@/components/launch-machine/MachineLaunchManifest";
import { ProjectGitNotice } from "@/components/ProjectGitNotice";
import { WorkspaceGitContext, type ProjectGit } from "@/hooks/useProjectGit";
import { useProvisional } from "@/hooks/useProvisionalConversation";
import { useUiTranslation } from "@/lib/i18n/ui";
import { DraftKeeper } from "./DraftKeeper";
import { DraftProjectNotice } from "./DraftProjectNotice";
import { LaunchProjectPicker } from "./LaunchProjectPicker";

/**
 * Where the first prompt will run, atop the composer card: its project while
 * that can change, then its machine, its worktree and its branch.
 */
export function ComposerLaunchManifest({
  session,
  showWorktreeChip,
}: {
  session: AgentSessionProps;
  showWorktreeChip: boolean;
}): ReactElement | null {
  const git = useContext(WorkspaceGitContext);
  const provisional = useProvisional();
  const picker = provisional && <LaunchProjectPicker conversation={provisional} />;
  const notice = provisional && (
    <>
      <DraftKeeper conversation={provisional} />
      <DraftProjectNotice conversation={provisional} />
    </>
  );
  if (showWorktreeChip && (git === null || git.branch)) {
    return (
      <>
        <MachineLaunchManifest
          featureId={session.featureId}
          providerId={session.selection?.providerId ?? null}
          worktreeProjectId={session.worktreeProjectId}
          worktreeDefaultBranch={session.worktreeDefaultBranch}
          worktreeProjectPath={session.worktreeProjectPath}
          worktreeMode={session.worktreeMode}
          onWorktreeModeChange={session.onWorktreeModeChange}
          worktreeSelectedBranch={session.worktreeSelectedBranch}
          onWorktreeBranchChange={session.onWorktreeBranchChange}
          projectPicker={picker}
        />
        {notice}
      </>
    );
  }
  if (picker) {
    return (
      <>
        <div data-launch-manifest className={LAUNCH_SENTENCE_CLASS}>
          <ProjectLead>{picker}</ProjectLead>
          {git && <FolderPlacement git={git} />}
        </div>
        {notice}
      </>
    );
  }
  if (!git || git.branch || session.needsFolderChoice) return null;
  return (
    <div className="mx-1.5 border-b border-border/60 px-1.5 py-2">
      <ProjectGitNotice git={git} />
    </div>
  );
}

/** Without a branch to start from, the agent works in the project's folder. */
function FolderPlacement({ git }: { git: ProjectGit }): ReactElement {
  const { t } = useUiTranslation();
  if (git.hasGit !== false) return <ProjectGitNotice git={git} />;
  return (
    <span className="px-1.5 font-medium text-foreground" data-launch-folder>
      {t("conversation.newConversation.projectFolder", "Project folder")}
    </span>
  );
}
