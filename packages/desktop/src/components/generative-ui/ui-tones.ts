import type { TONES } from "@/lib/generative-ui/catalog-components";

export type UiTone = (typeof TONES)[number];

/** Status colors for agent-written UI: the stream's accent tokens, never `--primary`. */
export const TONE_TEXT: Record<UiTone, string> = {
  neutral: "text-muted-foreground",
  info: "text-[var(--acc-cyan)]",
  success: "text-[var(--acc-green)]",
  warning: "text-[var(--acc-orange)]",
  danger: "text-[var(--acc-red)]",
};

export const TONE_PILL: Record<UiTone, string> = {
  neutral: "border-border bg-muted text-muted-foreground",
  info: "border-[color-mix(in_oklab,var(--acc-cyan)_35%,transparent)] bg-[color-mix(in_oklab,var(--acc-cyan)_14%,transparent)] text-[var(--acc-cyan)]",
  success:
    "border-[color-mix(in_oklab,var(--acc-green)_35%,transparent)] bg-[color-mix(in_oklab,var(--acc-green)_14%,transparent)] text-[var(--acc-green)]",
  warning:
    "border-[color-mix(in_oklab,var(--acc-orange)_35%,transparent)] bg-[color-mix(in_oklab,var(--acc-orange)_14%,transparent)] text-[var(--acc-orange)]",
  danger:
    "border-[color-mix(in_oklab,var(--acc-red)_35%,transparent)] bg-[color-mix(in_oklab,var(--acc-red)_14%,transparent)] text-[var(--acc-red)]",
};

export const TONE_BAR: Record<UiTone, string> = {
  neutral: "bg-muted-foreground",
  info: "bg-[var(--acc-cyan)]",
  success: "bg-[var(--acc-green)]",
  warning: "bg-[var(--acc-orange)]",
  danger: "bg-[var(--acc-red)]",
};
