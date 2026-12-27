import { useUiTranslation } from "@/lib/i18n/ui";
import type { ComponentProps, ReactElement } from "react";
import { useMinuteClock } from "@/hooks/useMinuteClock";
import { formatRelativeDistance, parseUTCDateTime } from "@/lib/date-utils";
import {
  formatSidebarAbsoluteTime,
  formatSidebarFullTime,
  formatSidebarRelativeTime,
  isSidebarTimeNow,
} from "@/lib/sidebar-time";

type ActivityTimeProps = Omit<ComponentProps<"time">, "children" | "dateTime" | "title"> & {
  /** A backend timestamp (UTC); nothing renders for a missing or invalid one. */
  iso: string | null | undefined;
  /** "ago": the relative time in words, where there is room for them. */
  mode?: "relative" | "absolute" | "ago";
};

/**
 * A conversation's last activity as the sidebar writes it ("5m", "2h", the
 * absolute time, or "5 minutes ago"), the full date in its tooltip, on the shared minute clock.
 */
export function ActivityTime({
  iso,
  mode = "relative",
  ...props
}: ActivityTimeProps): ReactElement | null {
  // Re-render on a language change: the labels follow the interface locale.
  const { t, i18n } = useUiTranslation();
  const now = useMinuteClock();
  if (!iso) return null;
  const date = parseUTCDateTime(iso);
  if (Number.isNaN(date.getTime())) return null;
  const inWords = (): string =>
    isSidebarTimeNow(date, now)
      ? t("common.time.justNow", "just now")
      : formatRelativeDistance(date, i18n.language);
  return (
    <time {...props} dateTime={date.toISOString()} title={formatSidebarFullTime(date)}>
      {mode === "ago"
        ? inWords()
        : mode === "relative"
          ? formatSidebarRelativeTime(date, now)
          : formatSidebarAbsoluteTime(date, now)}
    </time>
  );
}
