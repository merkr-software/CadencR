import { Layers2 } from "lucide-react";
import {
  ContextMenuActionItem,
  ContextMenuSubActionTrigger,
} from "@/components/ContextMenuActionItem";
import { ContextMenuSub, ContextMenuSubContent } from "@/components/ui/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { useSidebarWorkspaces } from "@/hooks/useSidebarWorkspaces";
import { useUiTranslation } from "@/lib/i18n/ui";
import { findSidebarWorkspace, sidebarWorkspaceLabel } from "@/lib/sidebar-workspaces";

export function ProjectWorkspaceMenu({
  projectId,
  menu,
}: {
  projectId: number;
  menu: "context" | "dropdown";
}) {
  const { t } = useUiTranslation();
  const configuration = useSidebarWorkspaces();
  const { workspaces, projectWorkspaceIds, isSaving, moveProject } = configuration;
  if (workspaces.length < 2) return null;

  const current = findSidebarWorkspace(configuration, projectWorkspaceIds[projectId]);
  const destinations = workspaces.filter((workspace) => workspace.id !== current.id);
  const label = t("project.rowMenus.moveToWorkspace", "Move to workspace");
  if (menu === "context") {
    return (
      <ContextMenuSub>
        <ContextMenuSubActionTrigger icon={Layers2} disabled={isSaving}>
          {label}
        </ContextMenuSubActionTrigger>
        <ContextMenuSubContent>
          {destinations.map((workspace) => (
            <ContextMenuActionItem
              key={workspace.id}
              disabled={isSaving}
              onSelect={() => void moveProject(projectId, workspace.id)}
            >
              {sidebarWorkspaceLabel(workspace, t)}
            </ContextMenuActionItem>
          ))}
        </ContextMenuSubContent>
      </ContextMenuSub>
    );
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger onClick={(event) => event.stopPropagation()} disabled={isSaving}>
        <Layers2 className="size-4" /> {label}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {destinations.map((workspace) => (
          <DropdownMenuItem
            key={workspace.id}
            disabled={isSaving}
            onClick={(event) => event.stopPropagation()}
            onSelect={() => void moveProject(projectId, workspace.id)}
          >
            {sidebarWorkspaceLabel(workspace, t)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
