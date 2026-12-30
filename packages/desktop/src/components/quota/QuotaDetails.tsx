import type { ReactElement } from "react";
import { History, Loader2, RefreshCw, TriangleAlert } from "lucide-react";
import type { QuotaSnapshot } from "@/api/generated";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { AccountQuotaView } from "@/hooks/useAccountQuota";
import { formatCompactAge } from "@/lib/date-utils";
import { formatExactNumber } from "@/lib/format-number";
import { useUiTranslation } from "@/lib/i18n/ui";
import {
  describeQuotaWindows,
  hasCredits,
  isQuotaStale,
  type QuotaWindowView,
} from "@/lib/quota/quota-model";
import { quotaPace, type QuotaPace } from "@/lib/quota/quota-pace";
import {
  formatBalance,
  formatLeft,
  quotaUnavailableText,
  quotaWindowName,
} from "@/lib/quota/quota-text";
import { formatAbsolute, formatRelative } from "@/lib/schedules/format";
import { cn } from "@/lib/utils";
import { QuotaPaceLine, SteadyMark } from "./QuotaPaceLine";
import { QUOTA_TONE } from "./quota-tone";

/** Every limit of an account: what is left, when it resets, how fresh it is. */
export function QuotaDetails({ view }: { view: AccountQuotaView }): ReactElement {
  const { t } = useUiTranslation();
  const { quota } = view;
  return (
    <div className="flex flex-col gap-3">
      {view.isLoading && <QuotaSkeleton />}
      {quota?.snapshot && <QuotaWindows snapshot={quota.snapshot} account={view} />}
      {quota?.unavailable && (
        <p className="text-xs leading-5 text-muted-foreground">
          {quotaUnavailableText(t, quota.unavailable)}
        </p>
      )}
      {view.error && <QuotaError error={view.error} keepsFigures={quota?.snapshot != null} />}
      {!view.isLoading && !quota?.unavailable && <QuotaFreshness view={view} />}
    </div>
  );
}

function QuotaWindows({
  snapshot,
  account,
}: {
  snapshot: QuotaSnapshot;
  account: AccountQuotaView;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <>
      {snapshot.windows.length === 0 ? (
        <p className="text-xs leading-5 text-muted-foreground">
          {t("quota.details.noWindows", "The provider lists no limit for this account.")}
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {describeQuotaWindows(snapshot, account.now).map((view) => (
            <QuotaWindowRow key={view.window.id} view={view} pace={quotaPace(view, account)} />
          ))}
        </ul>
      )}
      <QuotaCredits snapshot={snapshot} />
    </>
  );
}

function QuotaWindowRow({
  view,
  pace,
}: {
  view: QuotaWindowView;
  pace: QuotaPace | null;
}): ReactElement {
  const { t, i18n } = useUiTranslation();
  const { window, leftPercent, level } = view;
  const name = quotaWindowName(t, window, i18n.language);
  const alert = level != null && level !== "ok";
  const left =
    leftPercent == null
      ? t("quota.details.unknown", "Unknown")
      : t("quota.details.left", "{{percent}}% left", {
          percent: formatExactNumber(formatLeft(leftPercent), i18n.language),
        });
  return (
    <li className="flex flex-col gap-1.5" data-quota-window={level} data-quota-pace={pace?.state}>
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span className="min-w-0 truncate font-medium text-foreground">
          {name}
          {window.scope && (
            <span className="font-normal text-muted-foreground"> · {window.scope}</span>
          )}
        </span>
        <span
          className={cn("shrink-0 tabular-nums", alert ? "font-semibold" : "text-muted-foreground")}
          style={alert ? { color: QUOTA_TONE[level] } : undefined}
        >
          {left}
        </span>
      </div>
      <div className="relative" aria-hidden>
        <div className="h-1 overflow-hidden rounded-full bg-border/80">
          {leftPercent != null && level && (
            <div
              className="h-full rounded-full"
              style={{ width: `${leftPercent}%`, backgroundColor: QUOTA_TONE[level] }}
            />
          )}
        </div>
        {pace && <SteadyMark pace={pace} />}
      </div>
      <div className="text-[11px] leading-4 text-pretty text-muted-foreground">
        {pace && <QuotaPaceLine pace={pace} />}
        <p>
          <QuotaReset view={view} />
        </p>
      </div>
    </li>
  );
}

function QuotaReset({ view }: { view: QuotaWindowView }): ReactElement {
  const { t, i18n } = useUiTranslation();
  if (view.hasReset) {
    return <>{t("quota.details.hasReset", "Reset since these figures were read")}</>;
  }
  if (view.window.resets_at == null) {
    return <>{t("quota.details.resetUnknown", "Reset time not reported")}</>;
  }
  const date = new Date(view.window.resets_at * 1000);
  return (
    <>
      {t("quota.details.resets", "Resets {{relative}}", {
        relative: formatRelative(date, i18n.language),
      })}
      {" · "}
      {formatAbsolute(date, i18n.language)}
    </>
  );
}

function QuotaCredits({ snapshot }: { snapshot: QuotaSnapshot }): ReactElement | null {
  const { t, i18n } = useUiTranslation();
  if (!hasCredits(snapshot)) return null;
  const balance = snapshot.credits?.balance;
  return (
    <p className="text-[11px] leading-4 text-muted-foreground">
      {balance
        ? t(
            "quota.details.creditsBalance",
            "Past a limit, work goes on with paid credits ({{balance}} left).",
            { balance: formatBalance(balance, i18n.language) },
          )
        : t("quota.details.credits", "Past a limit, work goes on with paid usage.")}
    </p>
  );
}

function QuotaError({
  error,
  keepsFigures,
}: {
  error: string;
  keepsFigures: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <p role="alert" className="flex items-start gap-1.5 text-[11px] leading-4">
      <TriangleAlert className="mt-0.5 size-3 shrink-0 text-[var(--acc-yellow)]" aria-hidden />
      <span className="min-w-0 break-words">
        {keepsFigures
          ? t("quota.details.showingLast", "Showing the last known limits.")
          : t("quota.details.readFailed", "Couldn't read this account's limits.")}{" "}
        <span className="text-muted-foreground">{error}</span>
      </span>
    </p>
  );
}

function QuotaFreshness({ view }: { view: AccountQuotaView }): ReactElement {
  const { t, i18n } = useUiTranslation();
  const { quota, isRefreshing } = view;
  const stale = quota != null && isQuotaStale(quota, view.now);
  return (
    <div className="flex min-h-6 items-center gap-1.5 text-[11px] text-muted-foreground">
      {stale && <History className="size-3 shrink-0 text-[var(--acc-yellow)]" aria-hidden />}
      <span className="min-w-0 flex-1 truncate" data-quota-stale={stale || undefined}>
        {quota?.read_at != null &&
          t("quota.details.updated", "Updated {{age}}", {
            age: formatCompactAge(quota.read_at * 1000, t, i18n.language, { showDays: true }),
          })}
      </span>
      <Button
        variant="ghost"
        size="xs"
        className="phone:h-11"
        disabled={isRefreshing}
        onClick={view.refresh}
      >
        {isRefreshing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
        {t("quota.details.refresh", "Refresh")}
      </Button>
    </div>
  );
}

function QuotaSkeleton(): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div
      role="status"
      aria-label={t("quota.details.loading", "Reading limits")}
      className="flex flex-col gap-2"
    >
      <Skeleton className="h-3 w-2/3" />
      <Skeleton className="h-1 w-full" />
      <Skeleton className="h-3 w-1/2" />
    </div>
  );
}
