import {
  beginWorkspaceThemePreview,
  commitWorkspaceThemePreview,
} from "@/lib/themes/workspace-transition";
import type { ThemeDefinition, ThemeId } from "@/lib/themes";

const HIGHLIGHT = "--sidebar-workspace-highlight";

interface SwipeAppearance {
  strip: HTMLElement | null;
  outgoingIcon: HTMLElement | undefined;
  incomingIcon: HTMLElement | undefined;
  palette: ReturnType<typeof beginWorkspaceThemePreview>;
  themeId: ThemeId;
}

/** Only the visual selection follows the gesture; aria-pressed changes on activation. */
export function sidebarWorkspaceSwipeAppearance(sidebar: HTMLElement) {
  let current: SwipeAppearance | undefined;

  const clear = (): void => {
    if (!current) return;
    current.outgoingIcon?.style.removeProperty(HIGHLIGHT);
    current.incomingIcon?.style.removeProperty(HIGHLIGHT);
    current.strip?.removeAttribute("data-workspace-swiping");
    current.palette?.cancel();
    current = undefined;
  };

  return {
    preview(id: string, theme: ThemeDefinition): void {
      clear();
      const strip = sidebar.querySelector<HTMLElement>("[data-sidebar-workspace-icons]");
      const icons = Array.from(
        strip?.querySelectorAll<HTMLElement>("[data-sidebar-workspace-icon]") ?? [],
      );
      current = {
        strip,
        outgoingIcon: icons.find((icon) => icon.getAttribute("aria-pressed") === "true"),
        incomingIcon: icons.find((icon) => icon.dataset.sidebarWorkspaceIcon === id),
        palette: beginWorkspaceThemePreview(theme),
        themeId: theme.id,
      };
      strip?.setAttribute("data-workspace-swiping", "");
    },
    paint(progress: number): void {
      if (!current) return;
      current.outgoingIcon?.style.setProperty(HIGHLIGHT, String(1 - progress));
      current.incomingIcon?.style.setProperty(HIGHLIGHT, String(progress));
      current.palette?.paint(progress);
    },
    commit(activate: () => void): void {
      try {
        if (current?.palette) commitWorkspaceThemePreview(current.themeId, activate);
        else activate();
      } finally {
        clear();
      }
    },
    clear,
  };
}
