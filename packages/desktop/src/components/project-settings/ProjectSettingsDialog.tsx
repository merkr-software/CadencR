import { useMemo, useState, type ReactElement } from "react";
import type { Project } from "@/api/generated";
import { PHONE_PAGE_DIALOG_CLASS } from "@/components/FullscreenDialog";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { ProjectJsonProblems } from "@/components/settings/SettingsJsonControls";
import { SettingsIndexButton } from "@/components/settings/SettingsNavItem";
import { SettingsSection } from "@/components/settings/SettingsSection";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useProjectGit } from "@/hooks/useProjectGit";
import { useTrackFeature } from "@/lib/feature-usage";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { projectSettingsPages, type ProjectSettingsPageId } from "./project-settings-pages";
import { ProjectSettingsIdentity, ProjectSettingsNav } from "./ProjectSettingsNav";
import { ProjectSettingsPageContent } from "./ProjectSettingsPageContent";
import { useProjectSettingsState } from "./useProjectSettingsState";

interface ProjectSettingsDialogProps {
  projectId: number;
  projectName: string;
  authoringTarget?: Project["authoring_target"];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * A project's settings, laid out as the settings screen: a rail of pages under
 * the project's own badge, one page at a time beside it. A fixed box, so
 * changing page moves nothing but the page. On a phone the rail is the whole
 * dialog, and a page opens over it.
 */
export function ProjectSettingsDialog({
  open,
  onOpenChange,
  ...project
}: ProjectSettingsDialogProps): ReactElement {
  // Its route also saves an added project's color and the composer's choices.
  useTrackFeature("project_settings", open);
  const phone = useIsMobile();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        // Focus starts on the dialog, not in a ring around its first page.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
        }}
        // Escape clears a search before it closes the settings.
        onEscapeKeyDown={(event) => {
          const { target } = event;
          if (target instanceof HTMLInputElement && target.type === "search" && target.value) {
            event.preventDefault();
          }
        }}
        className={cn(
          "gap-0 overflow-hidden p-0",
          phone
            ? cn("flex flex-col", PHONE_PAGE_DIALOG_CLASS)
            : "flex h-[min(720px,85vh,var(--dialog-max-h))] w-[90vw] rounded-xl sm:max-w-[1040px]",
        )}
      >
        {/* Keyed: another project starts from its own values, on its first page. */}
        <ProjectSettingsBody
          key={project.projectId}
          {...project}
          open={open}
          phone={phone}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function ProjectSettingsBody({
  projectId,
  projectName,
  authoringTarget,
  open,
  phone,
  onClose,
}: Omit<ProjectSettingsDialogProps, "onOpenChange"> & {
  phone: boolean;
  onClose: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const git = useProjectGit(projectId, open);
  const hasGit = git.hasGit === true;
  const state = useProjectSettingsState(projectId, open);
  const pages = useMemo(
    () => projectSettingsPages({ hasGit, authoringTarget }, t),
    [hasGit, authoringTarget, t],
  );
  const [picked, setPicked] = useState<ProjectSettingsPageId | null>(null);
  // Pages stay mounted once seen: a publication form keeps what was typed in it.
  const [visited, setVisited] = useState<ReadonlySet<ProjectSettingsPageId>>(new Set());
  const pickedPage = pages.find((page) => page.id === picked);
  // A phone opens on the list of pages.
  const active = pickedPage ?? (phone ? undefined : pages[0]);

  const navigate = (pageId: ProjectSettingsPageId): void => {
    setVisited((seen) => new Set(seen).add(active?.id ?? pageId).add(pageId));
    setPicked(pageId);
  };

  const identity = <ProjectSettingsIdentity projectId={projectId} projectName={projectName} />;
  const nav = (
    <ProjectSettingsNav
      projectId={projectId}
      open={open}
      git={git}
      pages={pages}
      activePageId={active?.id ?? null}
      onNavigate={navigate}
      phone={phone}
    />
  );
  return (
    <>
      {phone ? (
        <DialogHeader className="shrink-0 border-b border-border py-2.5">{identity}</DialogHeader>
      ) : (
        <aside className="flex w-60 shrink-0 flex-col border-r border-border bg-[var(--sidebar)]">
          <div className="px-4 pt-4 pb-3">{identity}</div>
          {nav}
        </aside>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Once, for every page and for the phone's list of pages. */}
        <div className="max-h-2/5 shrink-0 overflow-y-auto px-4 pt-4 empty:hidden desktop:px-8 desktop:pt-10">
          <ProjectJsonProblems projectId={projectId} enabled={open} />
        </div>
        {phone && !active ? nav : null}
        {pages
          .filter((page) => page.id === active?.id || visited.has(page.id))
          .map((page) => (
            <div
              key={page.id}
              hidden={page.id !== active?.id}
              className="min-h-0 flex-1 overflow-y-auto"
            >
              <div className="animate-in fade-in-0 px-4 pt-4 pb-10 duration-200 ease-out desktop:px-8 desktop:pt-8">
                {phone ? <SettingsIndexButton onClick={() => setPicked(null)} /> : null}
                <SettingsSection
                  id={`project-settings-${page.id}`}
                  title={page.label}
                  description={page.description}
                >
                  <ProjectSettingsPageContent
                    pageId={page.id}
                    projectId={projectId}
                    open={open}
                    visible={page.id === active?.id}
                    onClose={onClose}
                    hasGit={hasGit}
                    authoringTarget={authoringTarget}
                    state={state}
                  />
                </SettingsSection>
              </div>
            </div>
          ))}
      </div>
    </>
  );
}
