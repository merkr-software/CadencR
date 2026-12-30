import { useProjectGit } from "@/hooks/useProjectGit";
import { ProjectGitNotice } from "./ProjectGitNotice";
import { UiTrans, useUiTranslation } from "@/lib/i18n/ui";
import { useProjectSettingsState } from "@/components/project-settings/useProjectSettingsState";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ProjectColorField } from "@/components/settings/ProjectColorField";
import { ProjectIconField } from "@/components/settings/ProjectIconField";
import { FoundConversations } from "@/components/import/FoundConversations";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { WorktreeSetupFields } from "@/components/settings/WorktreeSetupFields";
import { useProjectOnboardingDismissed } from "@/lib/project-onboarding";

/**
 * Lightweight onboarding shown right after a project is added: set the sidebar
 * color and the worktree defaults up front, so the user isn't dropped into a
 * project with no accent and no setup commands. Reuses the exact color picker
 * and worktree-setup inputs from Project Settings — everything autosaves, so
 * the footer button just closes. A "Don't show this again" checkbox suppresses
 * the modal for future project adds.
 */
export function NewProjectOnboardingDialog({
  projectId,
  projectName,
  open,
  onOpenChange,
  offersImport = true,
}: {
  projectId: number;
  projectName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Off where the screen behind already offers the conversations found. */
  offersImport?: boolean;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const git = useProjectGit(projectId, open);
  const { settings, save } = useProjectSettingsState(projectId, open);
  const { dismissed, setDismissed } = useProjectOnboardingDismissed();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(85vh,var(--dialog-max-h))] flex-col gap-0 p-0 sm:max-w-xl">
        <DialogHeader className="border-b border-border px-6 py-4 text-left">
          <DialogTitle className="text-base font-semibold">
            <UiTrans
              i18nKey="onboarding.project.title"
              defaults="Set up <project>{{projectName}}</project>"
              components={{ project: <span className="text-muted-foreground" /> }}
              values={{ projectName }}
            />
          </DialogTitle>
          <DialogDescription>
            {t(
              "onboarding.project.description",
              "A couple of defaults for this project. Everything saves as you go and can be changed later in Project Settings.",
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-1 flex-col gap-7 overflow-y-auto px-6 py-6">
          {offersImport ? <FoundConversations projectId={projectId} /> : null}
          <ProjectColorField
            resetKeyPrefix={String(projectId)}
            color={settings.color}
            onSave={save}
          />
          <ProjectIconField
            hasGit={git.hasGit === true}
            projectId={projectId}
            iconPath={settings.icon_path}
            onSave={save}
          />
          {git.hasGit ? (
            <SettingsCard>
              <WorktreeSetupFields
                resetKeyPrefix={String(projectId)}
                branchPrefix={settings.branch_prefix}
                setupWorktree={settings.setup_worktree}
                onSave={save}
                includeBranchPrefix={false}
                includeDestroyCommands={false}
              />
            </SettingsCard>
          ) : (
            <ProjectGitNotice git={git} />
          )}
        </div>

        <DialogFooter className="items-center justify-between border-t border-border px-6 py-4 sm:justify-between">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
            <Checkbox checked={dismissed} onCheckedChange={(next) => setDismissed(next === true)} />
            {t("onboarding.project.dismiss", "Don't show this for new projects")}
          </label>
          <Button onClick={() => onOpenChange(false)}>{t("common.done", "Done")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
