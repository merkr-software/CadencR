import { createContext, useCallback, useContext, useMemo, type ReactNode } from "react";
import { LazyBoundary } from "@/components/lazy/LazyBoundary";
import { lazyChunk } from "@/components/lazy/lazy-chunk";
import { useCloneProjectFlow } from "@/hooks/useCloneProjectFlow";
import { SIDEBAR_EXPANDED_PROJECTS_KEY, usePersistedIdSet } from "@/hooks/usePersistedIdSet";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useNewProjectOnboarding } from "@/lib/project-onboarding";

const CloneProjectDialog = lazyChunk(() =>
  import("./CloneProjectDialog").then((module) => module.CloneProjectDialog),
);
const NewProjectOnboardingDialog = lazyChunk(() =>
  import("./NewProjectOnboardingDialog").then((module) => module.NewProjectOnboardingDialog),
);

const ProjectCreationContext = createContext({
  showClone: () => {},
  maybeOnboard: (_project: { id: number; name: string }) => {},
});

export function useSidebarProjectCreation() {
  return useContext(ProjectCreationContext);
}

/** Clone polling outlives both the dialog and the active workspace's keyed page. */
export function SidebarProjectCreation({ children }: { children: ReactNode }) {
  const { t } = useUiTranslation();
  const { setMember } = usePersistedIdSet(SIDEBAR_EXPANDED_PROJECTS_KEY);
  const reveal = useCallback((projectId: number) => setMember(projectId, true), [setMember]);
  const { maybeOnboard, onboardingProject, close } = useNewProjectOnboarding();
  const clone = useCloneProjectFlow({ reveal, onboard: maybeOnboard });
  const actions = useMemo(
    () => ({ showClone: clone.show, maybeOnboard }),
    [clone.show, maybeOnboard],
  );
  return (
    <ProjectCreationContext.Provider value={actions}>
      {children}
      {clone.open && (
        <LazyBoundary
          label={t("lazy.labels.cloneProject", "clone from a URL")}
          variant="overlay"
          onDismiss={clone.close}
        >
          <CloneProjectDialog
            state={clone.state}
            url={clone.url}
            onUrlChange={clone.changeUrl}
            onStart={clone.start}
            onStop={clone.stop}
            onClose={clone.close}
            cancelFailed={Boolean(clone.cancelError)}
          />
        </LazyBoundary>
      )}
      {onboardingProject && (
        <LazyBoundary
          label={t("lazy.labels.projectSetup", "project setup")}
          variant="overlay"
          onDismiss={close}
        >
          <NewProjectOnboardingDialog
            projectId={onboardingProject.id}
            projectName={onboardingProject.name}
            open
            onOpenChange={(open) => {
              if (!open) close();
            }}
          />
        </LazyBoundary>
      )}
    </ProjectCreationContext.Provider>
  );
}
