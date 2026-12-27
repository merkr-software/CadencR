import type { ComponentProps, ReactElement } from "react";
import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useSeasonEvent, type SeasonEvent } from "@/lib/season/season-events";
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
 * One-click season-mode toggle for the sidebar chrome, shown only during an
 * event (see `season-events.ts`) and drawn with its icon, which lights up while
 * the mode is on.
 */
export function SeasonModeButton(props: SeasonModeButtonProps): ReactElement | null {
  const event = useSeasonEvent();
  return event && <SeasonToggle {...props} event={event} />;
}

function SeasonToggle({
  event,
  appearance = "footer",
  size = "icon",
  className,
}: SeasonModeButtonProps & { event: SeasonEvent }): ReactElement {
  const { t } = useUiTranslation();
  const { enabled, toggle, isLoading, isSaving } = useSeasonMode();
  const title = enabled
    ? t("appearance.season.turnOff", "Turn off season mode")
    : t("appearance.season.enable", "Turn on season mode");
  // The setting only flips once the backend confirms it, so the wait has to show.
  const icon = isSaving ? (
    <LoaderCircle
      className={cn("shrink-0 animate-spin", appearance === "footer" ? "size-3.5" : "size-4")}
      aria-hidden
    />
  ) : (
    <event.icon
      className={cn(
        "shrink-0",
        appearance === "footer" ? "size-3.5" : "size-4",
        enabled && "text-[var(--acc-cyan)]",
      )}
      aria-hidden
    />
  );

  if (appearance === "icon") {
    return (
      <Button
        type="button"
        variant="ghost"
        size={size}
        className={className}
        title={title}
        aria-label={title}
        aria-pressed={enabled}
        aria-busy={isSaving || undefined}
        disabled={isLoading}
        onClick={toggle}
      >
        {icon}
      </Button>
    );
  }
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      data-nav-item
      onClick={toggle}
      disabled={isLoading}
      title={title}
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
}
