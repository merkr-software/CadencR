import { flushSync } from "react-dom";
import { animationsDisabled } from "@/lib/animations/animations-disabled";
import type { SidebarWorkspaceDirection } from "@/lib/sidebar-workspaces";

interface SidebarScrollArea extends HTMLElement {
  startViewTransition?: Document["startViewTransition"];
}

export function slideSidebarWorkspace(
  direction: SidebarWorkspaceDirection,
  update: () => void,
): ViewTransition | undefined {
  const viewport = document.querySelector<SidebarScrollArea>(
    "[data-app-sidebar]:not([inert]) [data-sidebar-scroll]",
  );
  if (animationsDisabled() || !viewport?.startViewTransition || !viewport.checkVisibility()) {
    update();
    return;
  }

  // Scope the snapshots to the scrolling list so navigation controls and
  // the live conversation remain outside the transition.
  const transition = viewport.startViewTransition({
    types: [direction < 0 ? "workspace-previous" : "workspace-next"],
    update: () => flushSync(update),
  });
  // Skipping a transition or losing its capture still runs the update.
  void transition.ready.catch(() => transition.updateCallbackDone);
  return transition;
}
