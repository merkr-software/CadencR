import type { ReactElement } from "react";
import type { Project } from "@/api/generated";
import { CustomActionsManager } from "@/components/custom-actions/CustomActionsManager";
import { ProjectImportPage } from "@/components/import/ProjectImportPage";
import { ProviderPublicationPackagePreparation } from "@/components/ProviderPublicationPackagePreparation";
import { ProviderPublicationPreparation } from "@/components/ProviderPublicationPreparation";
import { ProjectColorField } from "@/components/settings/ProjectColorField";
import { ProjectEditorToolingSettings } from "@/components/settings/ProjectEditorToolingSettings";
import { ProjectIconField } from "@/components/settings/ProjectIconField";
import { ProjectPreferredMachineSetting } from "@/components/settings/ProjectPreferredMachineSetting";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { SettingsGroup } from "@/components/settings/SettingsGroup";
import { WorktreeSetupFields } from "@/components/settings/WorktreeSetupFields";
import { ThemePublicationPackagePreparation } from "@/components/ThemePublicationPackagePreparation";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useMachineRegistryStore } from "@/stores/machine-registry-store";
import type { ProjectSettingsPageId } from "./project-settings-pages";
import { PROJECT_SETTING_KEYS, type ProjectSettingsState } from "./useProjectSettingsState";
import { WorktreeList } from "./WorktreeList";

interface PageContentProps {
  projectId: number;
  open: boolean;
  hasGit: boolean;
  authoringTarget: Project["authoring_target"];
  /** Off while the page stays mounted behind another one. */
  visible: boolean;
  onClose: () => void;
  state: ProjectSettingsState;
}

/** The groups of one page of a project's settings. */
export function ProjectSettingsPageContent({
  pageId,
  ...props
}: PageContentProps & { pageId: ProjectSettingsPageId }): ReactElement {
  const { projectId, open, state, authoringTarget } = props;
  switch (pageId) {
    case "general":
      return <GeneralPage {...props} />;
    case "git":
      return (
        <SettingsCard>
          <WorktreeSetupFields
            resetKeyPrefix={String(projectId)}
            branchPrefix={state.settings[PROJECT_SETTING_KEYS.branchPrefix]}
            setupWorktree={state.settings[PROJECT_SETTING_KEYS.setupWorktree]}
            destroyWorktree={state.settings[PROJECT_SETTING_KEYS.destroyWorktree]}
            onSave={state.save}
          />
        </SettingsCard>
      );
    case "worktrees":
      return <WorktreeList projectId={projectId} visible={props.visible} />;
    case "conversations":
      return (
        <ProjectImportPage projectId={projectId} visible={props.visible} onClose={props.onClose} />
      );
    case "actions":
      return (
        <SettingsCard>
          <CustomActionsManager scope="project" projectId={projectId} />
        </SettingsCard>
      );
    case "editor":
      return <ProjectEditorToolingSettings projectId={projectId} enabled={open} />;
    case "publication":
      return <PublicationPage projectId={projectId} enabled={open} target={authoringTarget} />;
  }
}

function GeneralPage({ projectId, open, hasGit, state }: PageContentProps): ReactElement {
  return (
    <>
      <ProjectColorField
        resetKeyPrefix={String(projectId)}
        color={state.settings[PROJECT_SETTING_KEYS.color]}
        onSave={state.save}
      />
      <ProjectIconField
        hasGit={hasGit}
        projectId={projectId}
        iconPath={state.settings[PROJECT_SETTING_KEYS.iconPath]}
        onSave={state.save}
      />
      <MachinesGroup
        enabled={open}
        preferredMachine={state.settings[PROJECT_SETTING_KEYS.preferredMachine]}
        onSave={(nodeId) => state.save(PROJECT_SETTING_KEYS.preferredMachine, nodeId)}
      />
    </>
  );
}

/** Shown once other machines are paired, or while a pin is set (so it can be cleared). */
function MachinesGroup({
  enabled,
  preferredMachine,
  onSave,
}: {
  enabled: boolean;
  preferredMachine: string | undefined;
  onSave: (nodeId: string) => void;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const paired = useMachineRegistryStore((state) => state.peerIds.length > 0);
  if (!paired && !preferredMachine) return null;
  return (
    <SettingsGroup title={t("project.settingsDialog.machines", "Machines")}>
      <ProjectPreferredMachineSetting value={preferredMachine} enabled={enabled} onSave={onSave} />
    </SettingsGroup>
  );
}

function PublicationPage({
  projectId,
  enabled,
  target,
}: {
  projectId: number;
  enabled: boolean;
  target: Project["authoring_target"];
}): ReactElement | null {
  if (!target) return null;
  return (
    <>
      <ProviderPublicationPreparation projectId={projectId} enabled={enabled} pluginKind={target} />
      {target === "provider" ? (
        <ProviderPublicationPackagePreparation projectId={projectId} enabled={enabled} />
      ) : target === "theme" || target === "tab" ? (
        <ThemePublicationPackagePreparation
          projectId={projectId}
          enabled={enabled}
          pluginKind={target}
        />
      ) : // A plugin of several parts is packed with the cadencr command line
      // (docs/MULTI_EXPORT_PLUGINS.md).
      null}
    </>
  );
}
