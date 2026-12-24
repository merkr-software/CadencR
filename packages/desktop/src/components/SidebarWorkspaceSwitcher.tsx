import { useRef, useState, type ReactElement } from "react";
import { Check, ChevronsUpDown, LoaderCircle, Plus, Settings2 } from "lucide-react";
import {
  AdaptiveMenu,
  AdaptiveMenuContent,
  AdaptiveMenuItem,
  AdaptiveMenuTrigger,
} from "@/components/PhoneSheetMenu";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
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
  const onMenuCloseAutoFocus = (event: Event): void => {
    if (!openingEditor.current) return;
    openingEditor.current = false;
    event.preventDefault();
  };

  return (
    <div className="mb-2 shrink-0 px-1">
      <AdaptiveMenu>
        <AdaptiveMenuTrigger asChild>
          <Button
            ref={trigger}
            variant="ghost"
            size="sm"
            className="w-full justify-start gap-2 px-2 phone:h-11"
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
        </AdaptiveMenuTrigger>
        <AdaptiveMenuContent
          align="start"
          className="min-w-(--radix-dropdown-menu-trigger-width)"
          sheetTitle={t("sidebar.workspaces.switcherLabel", "Workspaces")}
          sheetTitleVisible
          onCloseAutoFocus={onMenuCloseAutoFocus}
          sheetOnCloseAutoFocus={onMenuCloseAutoFocus}
        >
          {workspaces.map((workspace) => {
            const selected = workspace.id === activeWorkspace.id;
            return (
              <AdaptiveMenuItem
                key={workspace.id}
                aria-current={selected || undefined}
                onSelect={() => setActiveWorkspace(workspace.id)}
              >
                <span className="min-w-0 flex-1 truncate">
                  {sidebarWorkspaceLabel(workspace, t)}
                </span>
                {selected && <Check aria-hidden />}
              </AdaptiveMenuItem>
            );
          })}
          <Separator className="my-1" />
          <AdaptiveMenuItem disabled={isSaving} onSelect={() => openEditor()}>
            <Plus />
            {t("sidebar.workspaces.create", "New workspace")}
          </AdaptiveMenuItem>
          <AdaptiveMenuItem disabled={isSaving} onSelect={() => openEditor(activeWorkspace)}>
            <Settings2 />
            {t("sidebar.workspaces.configure", "Workspace settings")}
          </AdaptiveMenuItem>
        </AdaptiveMenuContent>
      </AdaptiveMenu>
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
