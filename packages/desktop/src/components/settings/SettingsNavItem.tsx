import type { KeyboardEvent, ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";

/** One page of a settings rail: the settings screen's and the project settings' one. */
export function SettingsNavItem({
  icon,
  active = false,
  onClick,
  trailing,
  children,
}: {
  icon: ReactNode;
  active?: boolean;
  onClick: () => void;
  trailing?: ReactNode;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <button
      type="button"
      data-settings-nav-item=""
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative flex min-h-8 w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] outline-none transition-colors duration-100 focus-visible:ring-2 focus-visible:ring-ring/50 phone:min-h-11",
        active
          ? "bg-accent font-medium text-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      <span
        className={cn(
          "grid size-4 shrink-0 place-items-center",
          active ? "text-primary" : "text-muted-foreground",
        )}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {trailing ? (
        <span className="shrink-0 text-muted-foreground [&_svg]:size-4">{trailing}</span>
      ) : null}
    </button>
  );
}

/** On a phone the rail is a screen of its own: the way back to it, above a page. */
export function SettingsIndexButton({ onClick }: { onClick: () => void }): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <Button
      variant="ghost"
      size="sm"
      className="-ml-2 mb-2 h-11 gap-1 px-2 text-muted-foreground"
      onClick={onClick}
    >
      <ChevronLeft aria-hidden className="size-4" />
      {t("settings.nav.all", "All settings")}
    </Button>
  );
}

/** Arrow keys walk the rail's buttons; Up from the first returns to the search field, if any. */
export function moveSettingsNavFocus(
  event: KeyboardEvent<HTMLElement>,
  list: HTMLElement | null,
  search: HTMLInputElement | null = null,
): void {
  if (!list || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
  const items = [...list.querySelectorAll<HTMLElement>("[data-settings-nav-item]")];
  const index = items.indexOf(document.activeElement as HTMLElement);
  if (index === -1) return;
  event.preventDefault();
  const next = event.key === "ArrowDown" ? items[index + 1] : items[index - 1];
  if (next) next.focus();
  else if (event.key === "ArrowUp") search?.focus();
}
