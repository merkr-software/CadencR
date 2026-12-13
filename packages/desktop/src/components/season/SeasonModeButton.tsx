import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
} from "react";
import { LoaderCircle, Snowflake } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SeasonIntensitySlider } from "@/components/season/SeasonIntensitySlider";
import { useIsMobile } from "@/hooks/useIsMobile";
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

/** Grace period between the pointer leaving the panel and it closing, so the gap is crossable. */
const HOVER_CLOSE_MS = 140;

const FOOTER_CLASS =
  "h-5 shrink-0 rounded-[var(--radius-pill)] border border-transparent px-2 py-0.5 text-muted-foreground hover:border-border focus-visible:border-border phone:min-h-11 phone:min-w-11 phone:justify-center";

/**
 * The open state of a panel that follows the pointer and the keyboard, plus the
 * one guard they need: a close the user asked for (Escape, an outside click, a
 * second press) must not be undone by the focus that lands back on the trigger.
 */
function useHoverPanel() {
  const [open, setOpen] = useState(false);
  /** The open came from the pointer, so moving focus into the panel would be a steal. */
  const pointer = useRef(false);
  const closedByUser = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelClose = useCallback((): void => {
    if (closeTimer.current == null) return;
    clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }, []);
  useEffect(() => cancelClose, [cancelClose]);

  const show = useCallback((): void => {
    cancelClose();
    closedByUser.current = false;
    setOpen(true);
  }, [cancelClose]);

  const hideSoon = useCallback((): void => {
    cancelClose();
    closeTimer.current = setTimeout(() => setOpen(false), HOVER_CLOSE_MS);
  }, [cancelClose]);

  const changeOpen = useCallback(
    (next: boolean): void => {
      cancelClose();
      if (!next) closedByUser.current = true;
      setOpen(next);
    },
    [cancelClose],
  );

  return { open, pointer, closedByUser, show, hideSoon, changeOpen };
}

/**
 * One-click season-mode toggle for the sidebar chrome. Available on every
 * theme; the icon lights up in the accent color while the mode is on.
 *
 * While the mode is on, hovering or focusing the button opens the snowfall
 * reglette above it. It is a popover rather than a hover card on purpose: the
 * panel holds a control, so its content has to stay tabbable, which a hover
 * card forbids. Nothing is drawn while the mode is off, there is no snow to
 * dial.
 *
 * The phone layout gets the plain button: a footer panel is the wrong shape
 * there, and Settings → Appearance carries the same reglette as a row.
 */
export function SeasonModeButton({
  appearance = "footer",
  size = "icon",
  className,
}: SeasonModeButtonProps): ReactElement {
  const { t } = useUiTranslation();
  const { enabled, toggle, isLoading, isSaving } = useSeasonMode();
  const phone = useIsMobile();
  const { open, pointer, closedByUser, show, hideSoon, changeOpen } = useHoverPanel();
  const iconOnly = appearance === "icon";

  const title = enabled
    ? t("appearance.season.turnOff", "Turn off season mode")
    : t("appearance.season.turnOn", "Turn on season mode (holiday snow)");
  // The reglette names the button well enough while it is on, and a native
  // tooltip would pop over the panel it just opened.
  const tooltip = enabled ? undefined : title;
  // The setting only flips once the backend confirms it, so the wait has to show.
  const icon = isSaving ? (
    <LoaderCircle
      className={cn("shrink-0 animate-spin", iconOnly ? "size-4" : "size-3.5")}
      aria-hidden
    />
  ) : (
    <Snowflake
      className={cn(
        "shrink-0",
        iconOnly ? "size-4" : "size-3.5",
        enabled && "text-[var(--acc-cyan)]",
      )}
      aria-hidden
    />
  );

  const toggleButton = (
    <Button
      type="button"
      variant="ghost"
      size={iconOnly ? size : "xs"}
      data-nav-item={iconOnly ? undefined : true}
      className={iconOnly ? className : cn(FOOTER_CLASS, className)}
      title={tooltip}
      aria-label={title}
      aria-pressed={enabled}
      aria-busy={isSaving || undefined}
      disabled={isLoading}
      onClick={toggle}
      onMouseEnter={() => {
        pointer.current = true;
        show();
      }}
      onMouseLeave={hideSoon}
      onKeyDown={() => {
        pointer.current = false;
      }}
      onFocus={() => {
        if (!closedByUser.current) show();
      }}
      onBlur={() => {
        closedByUser.current = false;
      }}
    >
      {icon}
    </Button>
  );

  if (phone) return toggleButton;

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>{toggleButton}</PopoverTrigger>
      {enabled ? (
        <PopoverContent
          side="top"
          align="center"
          sideOffset={10}
          collisionPadding={12}
          className="w-auto p-3"
          onMouseEnter={show}
          onMouseLeave={hideSoon}
          onOpenAutoFocus={(event) => {
            // Hovering must never pull the caret out of the prompt bar.
            if (pointer.current) event.preventDefault();
          }}
        >
          <SeasonIntensitySlider />
        </PopoverContent>
      ) : null}
    </Popover>
  );
}
