import type { ComponentProps, ReactElement } from "react";
import { LoaderCircle, Snowflake } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { SeasonIntensitySlider } from "@/components/season/SeasonIntensitySlider";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useSeasonMode } from "@/lib/season/season-setting";
import { cn } from "@/lib/utils";

interface SeasonModeButtonProps {
  /**
   * `footer` is the sidebar footer's pill. `icon` is a ghost icon button that
   * matches the collapsed rail and titlebar actions: pass their size and classes.
   */
  appearance?: "footer" | "icon";
  size?: ComponentProps<typeof Button>["size"];
  className?: string;
}

/**
 * One-click season-mode toggle for the sidebar chrome. Available on every
 * theme; the icon lights up in the accent color while the mode is on.
 *
 * While the mode is on, hovering the button slides the snowfall reglette out
 * above it. Nothing is drawn while it is off: there is no snow to dial, and a
 * dead control under the pointer is worse than no control. Hover is the right
 * trigger here because the sidebar has no room for a permanent fifth row, and
 * for the same reason the panel is portalled above the button rather than laid
 * out next to it.
 */
export function SeasonModeButton({
  appearance = "footer",
  size = "icon",
  className,
}: SeasonModeButtonProps): ReactElement {
  const { t } = useUiTranslation();
  const { enabled, toggle, isLoading, isSaving } = useSeasonMode();
  const title = enabled
    ? t("appearance.season.turnOff", "Turn off season mode")
    : t("appearance.season.turnOn", "Turn on season mode (holiday snow)");
  // The reglette names the button well enough while it is on, and a native
  // tooltip would pop over the panel it just opened.
  const tooltip = enabled ? undefined : title;
  // The setting only flips once the backend confirms it, so the wait has to show.
  const icon = isSaving ? (
    <LoaderCircle
      className={cn("shrink-0 animate-spin", appearance === "footer" ? "size-3.5" : "size-4")}
      aria-hidden
    />
  ) : (
    <Snowflake
      className={cn(
        "shrink-0",
        appearance === "footer" ? "size-3.5" : "size-4",
        enabled && "text-[var(--acc-cyan)]",
      )}
      aria-hidden
    />
  );

  const toggleButton =
    appearance === "icon" ? (
      <Button
        type="button"
        variant="ghost"
        size={size}
        className={className}
        title={tooltip}
        aria-label={title}
        aria-pressed={enabled}
        aria-busy={isSaving || undefined}
        disabled={isLoading}
        onClick={toggle}
      >
        {icon}
      </Button>
    ) : (
      <Button
        type="button"
        variant="ghost"
        size="xs"
        data-nav-item
        onClick={toggle}
        disabled={isLoading}
        title={tooltip}
        aria-label={title}
        aria-pressed={enabled}
        aria-busy={isSaving || undefined}
        className={cn(
          "h-5 shrink-0 rounded-[var(--radius-pill)] border border-transparent px-2 py-0.5",
          "text-muted-foreground",
          "hover:border-border focus-visible:border-border",
          "phone:min-h-11 phone:min-w-11 phone:justify-center",
          className,
        )}
      >
        {icon}
      </Button>
    );

  return (
    <HoverCard openDelay={120} closeDelay={160}>
      <HoverCardTrigger asChild>{toggleButton}</HoverCardTrigger>
      {enabled ? (
        <HoverCardContent
          side="top"
          align="center"
          sideOffset={10}
          collisionPadding={12}
          className="w-auto p-3"
        >
          <SeasonIntensitySlider />
        </HoverCardContent>
      ) : null}
    </HoverCard>
  );
}
