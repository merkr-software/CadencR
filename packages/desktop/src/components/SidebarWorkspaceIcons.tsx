import { useEffect, useRef, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useSidebarWorkspaces } from "@/hooks/useSidebarWorkspaces";
import { useUiTranslation } from "@/lib/i18n/ui";
import { sidebarWorkspaceIcon, sidebarWorkspaceLabel } from "@/lib/sidebar-workspaces";

export function SidebarWorkspaceIcons(): ReactElement | null {
  const { t } = useUiTranslation();
  const { activeWorkspace, workspaces, setActiveWorkspace, isLoading, error } =
    useSidebarWorkspaces();
  const strip = useRef<HTMLDivElement>(null);
  const activeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const viewport = strip.current;
    const button = activeButton.current;
    if (!viewport || !button || viewport.scrollWidth <= viewport.clientWidth) return;
    const bounds = viewport.getBoundingClientRect();
    const selected = button.getBoundingClientRect();
    const left = selected.left - bounds.left - 4;
    const right = selected.right - bounds.right + 4;
    if (left < 0 || right > 0) viewport.scrollBy({ left: left < 0 ? left : right });
  }, [activeWorkspace.id, error, isLoading, workspaces.length]);

  if (isLoading || error) return null;

  return (
    <div
      ref={strip}
      role="group"
      aria-label={t("sidebar.workspaces.switcherLabel", "Workspaces")}
      data-sidebar-workspace-icons
      className="w-[90%] min-w-0 overflow-x-auto overscroll-x-contain border-t border-border/60 [scrollbar-width:none]"
    >
      <TooltipProvider delayDuration={300}>
        <div className="mx-auto flex w-max items-center gap-1 px-1 pt-1.5 pb-1">
          {workspaces.map((workspace, index) => {
            const label = sidebarWorkspaceLabel(workspace, t);
            const selected = activeWorkspace.id === workspace.id;
            return (
              <Tooltip key={workspace.id}>
                <TooltipTrigger asChild>
                  <Button
                    ref={selected ? activeButton : undefined}
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={label}
                    aria-pressed={selected}
                    data-sidebar-workspace-icon={workspace.id}
                    onClick={() => setActiveWorkspace(workspace.id)}
                    className="border border-transparent text-base !leading-none aria-pressed:border-border aria-pressed:bg-accent phone:size-11"
                  >
                    <span aria-hidden>{sidebarWorkspaceIcon(workspace, index)}</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top">{label}</TooltipContent>
              </Tooltip>
            );
          })}
        </div>
      </TooltipProvider>
    </div>
  );
}
