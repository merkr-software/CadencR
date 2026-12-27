import { useUiTranslation } from "@/lib/i18n/ui";
import { memo } from "react";
import { ChevronDown, ChevronRight, FolderOpen, GitBranch, Plus, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarDisplayOptionsButton } from "@/components/SidebarDisplayOptionsPopover";
import { HOVER_REVEAL_CLASS, SECTION_DIVIDER_CLASS } from "@/components/SidebarBlock";
import type { SectionFold, SectionReorder } from "@/hooks/useSidebarSections";
import { SidebarLensMenu } from "@/components/SidebarLensMenu";
import { cn } from "@/lib/utils";

interface SidebarProjectsHeaderProps {
  /** Pick a folder on this computer (desktop shell only). */
  onAddProject: () => void;
  /** Clone a repository from its URL on the machine running the service. */
  onCloneProject: () => void;
  isAddingProject: boolean;
  canPickFolder: boolean;
  /** Omitted when there is nothing to re-sort (projects sorted live or by name, or not shown). */
  onRefresh?: () => void;
  isRefreshing: boolean;
  /** Folds the list away under its header, like the blocks. */
  fold: SectionFold;
  /** Dragging the header moves the list among the sidebar's sections. */
  dragHandle: SectionReorder["handle"];
}

/**
 * "Projects" sidebar header: section label plus the display options, the
 * add-project and re-sort (manual refresh) actions. Refresh re-adopts the backend's
 * most-recent-user-message ordering for projects (see `useOrderedProjects`).
 * Memoized: its props hold still while the open conversation changes.
 */
export const SidebarProjectsHeader = memo(function SidebarProjectsHeader({
  onAddProject,
  onCloneProject,
  isAddingProject,
  canPickFolder,
  onRefresh,
  isRefreshing,
  fold,
  dragHandle,
}: SidebarProjectsHeaderProps) {
  const { t } = useUiTranslation();
  return (
    <div
      {...dragHandle}
      className={cn("group flex items-center justify-between px-2", SECTION_DIVIDER_CLASS)}
    >
      <SidebarLensMenu />
      <div className="flex items-center gap-0.5 phone:-mr-2 phone:gap-0">
        <SidebarDisplayOptionsButton
          section="projects"
          className={cn(HOVER_REVEAL_CLASS, "phone:size-11")}
        />
        {onRefresh && (
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={onRefresh}
            disabled={isRefreshing}
            title={t("sidebar.projectsHeader.reSortProjects", "Re-sort projects")}
            aria-label={t("sidebar.projectsHeader.reSortProjects", "Re-sort projects")}
            className={cn(HOVER_REVEAL_CLASS, "phone:size-11")}
          >
            <RefreshCw className={isRefreshing ? "animate-spin" : undefined} />
          </Button>
        )}
        <AddProjectMenu
          onAddProject={onAddProject}
          onCloneProject={onCloneProject}
          isAddingProject={isAddingProject}
          canPickFolder={canPickFolder}
        />
        <Button
          variant="ghost"
          size="icon-xs"
          data-nav-item
          onClick={fold.toggle}
          aria-expanded={fold.expanded}
          title={
            fold.expanded
              ? t("sidebar.projectsHeader.collapseProjects", "Collapse projects")
              : t("sidebar.projectsHeader.expandProjects", "Expand projects")
          }
          aria-label={
            fold.expanded
              ? t("sidebar.projectsHeader.collapseProjects", "Collapse projects")
              : t("sidebar.projectsHeader.expandProjects", "Expand projects")
          }
          className="text-foreground/65 hover:text-foreground phone:size-11"
        >
          {fold.expanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        </Button>
      </div>
    </div>
  );
});

/** The header's "+": open a folder (desktop shell) or clone from a URL. */
function AddProjectMenu({
  onAddProject,
  onCloneProject,
  isAddingProject,
  canPickFolder,
}: Pick<
  SidebarProjectsHeaderProps,
  "onAddProject" | "onCloneProject" | "isAddingProject" | "canPickFolder"
>) {
  const { t } = useUiTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          disabled={isAddingProject}
          title={t("sidebar.projectsHeader.addProject", "Add project")}
          aria-label={t("sidebar.projectsHeader.addProject", "Add project")}
          className={cn(HOVER_REVEAL_CLASS, "phone:size-11")}
        >
          <Plus />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {canPickFolder ? (
          <DropdownMenuItem onSelect={onAddProject}>
            <FolderOpen />
            {t("sidebar.projectsHeader.openFolder", "Open a folder…")}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={onCloneProject}>
          <GitBranch />
          {t("sidebar.projectsHeader.cloneFromUrl", "Clone from a URL…")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
