import type { ReactElement } from "react";
import { MonitorIcon } from "lucide-react";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { RowMachineBadge } from "@/lib/row-machine";
import { cn } from "@/lib/utils";

/**
 * Where a row's conversation runs, among its details: the machine glyph and
 * its name, or the glyph alone (the name in its tooltip). An offline machine
 * is dimmed and says so. Beside the title it starts from 3.5rem and takes only
 * the room the title leaves (`FeatureRowTitleLine`), so the name truncates
 * before the title does; it never takes more than 6rem.
 */
export function FeatureMachineBadge({ badge }: { badge: RowMachineBadge }): ReactElement {
  const { t } = useUiTranslation();
  const name = badge.name ?? t("sidebar.machine.thisMachine", "This machine");
  const label =
    badge.name === null
      ? t("sidebar.machine.runsHere", "Runs on this machine")
      : badge.online
        ? t("sidebar.machine.runsOn", "Runs on {{name}}", { name })
        : t("sidebar.machine.runsOnOffline", "Runs on {{name}} (offline)", { name });
  return (
    <span
      data-feature-machine={badge.style}
      data-machine-offline={badge.online ? undefined : ""}
      title={label}
      aria-label={label}
      role="img"
      className={cn(
        "inline-flex min-w-0 shrink items-center gap-1 text-muted-foreground",
        // From 3.5rem (a few letters) it takes the room the title leaves, up to its full name.
        badge.style === "name" ? "max-w-fit grow-[99] basis-14" : "shrink-0",
        !badge.online && "opacity-55",
      )}
    >
      <MonitorIcon className="size-3 shrink-0" aria-hidden />
      {badge.style === "name" && <span className="max-w-24 truncate text-[10.5px]">{name}</span>}
    </span>
  );
}
