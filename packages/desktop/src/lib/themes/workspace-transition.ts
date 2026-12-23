import { animationsDisabled } from "@/lib/animations/animations-disabled";
import { REDUCED_MOTION_MEDIA_QUERY } from "@/lib/animations/useSystemReducedMotion";
import { applyThemeToDocument, readComputedTheme } from "./apply";
import type { ThemeDefinition, ThemeId } from "./types";
import type { ThemeTokenKey } from "./tokens";
import "@/workspace-theme-transition.css";

// Only required color tokens, registered in workspace-theme-transition.css.
const WORKSPACE_PALETTE = [
  "--background",
  "--foreground",
  "--card",
  "--card-foreground",
  "--surface-sunken",
  "--popover",
  "--popover-foreground",
  "--primary",
  "--primary-foreground",
  "--muted",
  "--muted-foreground",
  "--accent",
  "--accent-foreground",
  "--border",
  "--sidebar",
  "--sidebar-foreground",
] as const satisfies readonly ThemeTokenKey[];
const WORKSPACE_PALETTE_FADE = "workspace-palette-fade";
let previewedTheme: ThemeId | undefined;

function capturePalette(style: CSSStyleDeclaration): Keyframe {
  return Object.fromEntries(
    WORKSPACE_PALETTE.map((token) => [token, style.getPropertyValue(token)]),
  );
}

function canFade(root: HTMLElement): boolean {
  return (
    !document.hidden &&
    typeof root.animate === "function" &&
    typeof globalThis.CSS?.registerProperty === "function" &&
    !animationsDisabled() &&
    (root.dataset.animations === "on" || !window.matchMedia?.(REDUCED_MOTION_MEDIA_QUERY).matches)
  );
}

function targetPalette(theme: ThemeDefinition, fade: Animation | undefined): Keyframe {
  const { cssVars } = theme;
  if (cssVars) {
    return Object.fromEntries(WORKSPACE_PALETTE.map((token) => [token, cssVars[token]]));
  }
  // A click fade may be overriding the root's stylesheet colors. Set its
  // effect aside while reading the destination, then restore it before paint.
  const effect = fade?.effect;
  if (fade) fade.effect = null;
  try {
    return readComputedTheme(theme.id, capturePalette);
  } finally {
    if (fade && effect) fade.effect = effect;
  }
}

interface WorkspaceThemePreview {
  paint: (progress: number) => void;
  cancel: () => void;
}

export function beginWorkspaceThemePreview(
  theme: ThemeDefinition,
): WorkspaceThemePreview | undefined {
  const root = document.documentElement;
  if (root.dataset.theme === theme.id || !canFade(root)) return undefined;

  const fade = root.getAnimations().find((animation) => animation.id === WORKSPACE_PALETTE_FADE);
  const outgoing = capturePalette(getComputedStyle(root));
  const incoming = targetPalette(theme, fade);
  fade?.pause();
  const animation = root.animate([outgoing, incoming], { duration: 1, fill: "both" });
  animation.pause();
  animation.currentTime = 0;
  return {
    paint(progress) {
      animation.currentTime = progress;
    },
    cancel() {
      animation.cancel();
      // On commit useThemeSync cancels the old fade. On reversal or abort,
      // resume it from the same colors the swipe started with.
      if (fade?.playState === "paused") fade.play();
    },
  };
}

/** A swipe has already blended to this theme by the time it activates its workspace. */
export function commitWorkspaceThemePreview(themeId: ThemeId, activate: () => void): void {
  previewedTheme = themeId;
  try {
    activate();
  } finally {
    previewedTheme = undefined;
  }
}

export function applyWorkspaceTheme(
  themeId: ThemeId,
  workspaceChanged: boolean,
  previousFade: Animation | undefined,
): Animation | undefined {
  if (typeof document === "undefined") return undefined;
  const root = document.documentElement;
  const outgoing =
    workspaceChanged &&
    previewedTheme !== themeId &&
    root.dataset.theme !== themeId &&
    canFade(root)
      ? capturePalette(getComputedStyle(root))
      : undefined;

  // Read the visible colors before interrupting a running fade. Apply the
  // target first so the browser theme-color metadata sees the final colors.
  previousFade?.cancel();
  applyThemeToDocument(themeId);
  if (!outgoing) return undefined;
  const fade = root.animate([outgoing, capturePalette(getComputedStyle(root))], {
    duration: 220,
    easing: "ease",
  });
  fade.id = WORKSPACE_PALETTE_FADE;
  return fade;
}
