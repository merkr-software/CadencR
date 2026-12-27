import { useRef, type ReactElement } from "react";
import { ChevronRight } from "lucide-react";
import { useListProjectWorktrees } from "@/api/generated";
import { ProjectBadge } from "@/components/ProjectBadge";
import { ProjectGitNotice } from "@/components/ProjectGitNotice";
import { DialogTitle } from "@/components/ui/dialog";
import { ProjectJsonActions } from "@/components/settings/SettingsJsonControls";
import { moveSettingsNavFocus, SettingsNavItem } from "@/components/settings/SettingsNavItem";
import { useProjectColor } from "@/hooks/useProjectColor";
import type { ProjectGit } from "@/hooks/useProjectGit";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import type { ProjectSettingsPage, ProjectSettingsPageId } from "./project-settings-pages";

/**
 * Whose settings these are: the project as the app shows it, its logo or its
 * dot on a wash of its color, so a change on the General page shows at once.
 */
export function ProjectSettingsIdentity({
  projectId,
  projectName,
}: {
  projectId: number;
  projectName: string;
}): ReactElement {
  const { t } = useUiTranslation();
  const color = useProjectColor(projectId);
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span
        aria-hidden
        className="grid size-9 shrink-0 place-items-center rounded-lg transition-colors duration-200"
        style={{ backgroundColor: `color-mix(in oklab, #${color} 18%, transparent)` }}
      >
        <ProjectBadge
          projectId={projectId}
          className="size-6"
          fallback={
            <span
              className="size-3 rounded-full transition-colors duration-200"
              style={{ backgroundColor: `#${color}` }}
            />
          }
        />
      </span>
      <DialogTitle className="min-w-0 space-y-1 text-left">
        <span className="block truncate text-sm leading-tight font-semibold" title={projectName}>
          {projectName}
        </span>
        <span className="block text-xs leading-tight font-normal text-muted-foreground">
          {t("settings.general.json.projectTitle", "Project settings")}
        </span>
      </DialogTitle>
    </div>
  );
}

/** The pages of a project's settings, then the way to its file. The whole screen on a phone. */
export function ProjectSettingsNav({
  projectId,
  open,
  git,
  pages,
  activePageId,
  onNavigate,
  phone,
}: {
  projectId: number;
  open: boolean;
  git: ProjectGit;
  pages: readonly ProjectSettingsPage[];
  activePageId: ProjectSettingsPageId | null;
  onNavigate: (pageId: ProjectSettingsPageId) => void;
  phone: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const listRef = useRef<HTMLElement | null>(null);
  const worktrees = useListProjectWorktrees(
    { project_id: projectId },
    { query: { enabled: open && git.hasGit === true } },
  );
  const worktreeCount = worktrees.data?.length ?? 0;
  return (
    <>
      <nav
        ref={listRef}
        aria-label={t("settings.nav.sidebar.pages", "Settings pages")}
        onKeyDown={(event) => moveSettingsNavFocus(event, listRef.current)}
        className={cn(
          "min-h-0 flex-1 overflow-y-auto",
          phone ? "px-3 py-2" : "space-y-px px-2 py-1",
        )}
      >
        {pages.map((page) => (
          <SettingsNavItem
            key={page.id}
            icon={page.icon}
            active={page.id === activePageId}
            onClick={() => onNavigate(page.id)}
            trailing={
              <span className="flex items-center gap-1 text-xs tabular-nums">
                {page.id === "worktrees" && worktreeCount > 0 ? worktreeCount : null}
                {phone ? <ChevronRight aria-hidden /> : null}
              </span>
            }
          >
            {page.label}
          </SettingsNavItem>
        ))}
        {/* Why a folder has fewer pages than a repository. */}
        {git.hasGit !== true ? (
          <div className="px-2.5 pt-3 pb-2 [&>*]:text-xs">
            <ProjectGitNotice git={git} />
          </div>
        ) : null}
      </nav>
      <div className="shrink-0 border-t border-border px-2 py-2">
        <ProjectJsonActions projectId={projectId} enabled={open} />
        <p className="px-2.5 pt-1 pb-1 text-[11px] text-muted-foreground">
          {t("project.settingsDialog.changesSaveAutomatically", "Changes save automatically.")}
        </p>
      </div>
    </>
  );
}
