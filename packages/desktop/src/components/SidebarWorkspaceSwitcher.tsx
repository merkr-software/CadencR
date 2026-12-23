import { useRef, useState, type ReactElement } from "react";
import { Check, ChevronsUpDown, LoaderCircle, Plus, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSidebarWorkspaces } from "@/hooks/useSidebarWorkspaces";
import { useUiTranslation } from "@/lib/i18n/ui";
import {
  sidebarWorkspaceIcon,
  sidebarWorkspaceLabel,
  type SidebarWorkspace,
} from "@/lib/sidebar-workspaces";
import { SidebarWorkspaceDialog } from "./SidebarWorkspaceDialog";

export function SidebarWorkspaceSwitcher(): ReactElement {
  const { t } = useUiTranslation();
  const { activeWorkspace, workspaces, setActiveWorkspace, isLoading, isSaving, error } =
    useSidebarWorkspaces();
  const [editor, setEditor] = useState<{ workspace?: SidebarWorkspace } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const openingEditor = useRef(false);
  const activeLabel = sidebarWorkspaceLabel(activeWorkspace, t);
  const activeIndex = workspaces.findIndex((workspace) => workspace.id === activeWorkspace.id);
  const openEditor = (workspace?: SidebarWorkspace): void => {
    openingEditor.current = true;
    setEditor({ workspace });
  };

  return (
    <div className="mb-2 shrink-0 px-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            variant="ghost"
            size="sm"
            className="w-full justify-start gap-2 px-2"
            disabled={isLoading || Boolean(error)}
            aria-busy={isLoading || isSaving}
            aria-label={t("sidebar.workspaces.switch", "Switch workspace ({{workspace}})", {
              workspace: activeLabel,
            })}
          >
            {isLoading || isSaving ? (
              <LoaderCircle className="animate-spin" />
            ) : (
              <span aria-hidden className="w-4 shrink-0 text-center text-base leading-none">
                {sidebarWorkspaceIcon(activeWorkspace, activeIndex)}
              </span>
            )}
            <span className="min-w-0 flex-1 truncate text-left">
              {isLoading ? t("sidebar.workspaces.loading", "Loading workspaces…") : activeLabel}
            </span>
            <ChevronsUpDown className="size-3.5 text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="min-w-(--radix-dropdown-menu-trigger-width)"
          onCloseAutoFocus={(event) => {
            if (!openingEditor.current) return;
            openingEditor.current = false;
            event.preventDefault();
          }}
        >
          {workspaces.map((workspace) => {
            const selected = workspace.id === activeWorkspace.id;
            return (
              <DropdownMenuItem
                key={workspace.id}
                role="menuitemradio"
                aria-checked={selected}
                onSelect={() => setActiveWorkspace(workspace.id)}
              >
                <span className="min-w-0 flex-1 truncate">
                  {sidebarWorkspaceLabel(workspace, t)}
                </span>
                {selected && <Check aria-hidden />}
              </DropdownMenuItem>
            );
          })}
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={isSaving} onSelect={() => openEditor()}>
            <Plus />
            {t("sidebar.workspaces.create", "New workspace")}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={isSaving} onSelect={() => openEditor(activeWorkspace)}>
            <Settings2 />
            {t("sidebar.workspaces.configure", "Workspace settings")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {error && (
        <p role="alert" className="px-2 text-xs text-destructive">
          {error}
        </p>
      )}
      {editor && (
        <SidebarWorkspaceDialog
          workspace={editor.workspace}
          onClose={() => setEditor(null)}
          onRestoreFocus={() => trigger.current?.focus()}
        />
      )}
    </div>
  );
}
