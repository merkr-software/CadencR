import type { ReactElement } from "react";
import { Gauge } from "lucide-react";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { QuotaPace } from "@/lib/quota/quota-pace";
import { quotaPaceText } from "@/lib/quota/quota-text";
import { formatAbsolute, formatRelative } from "@/lib/schedules/format";
import { cn } from "@/lib/utils";

/** Where the bar would end had the limit been used evenly. */
export function SteadyMark({ pace }: { pace: QuotaPace }): ReactElement {
  return (
    <span
      data-quota-steady
      className="absolute -top-[3px] h-2.5 w-0.5 -translate-x-1/2 rounded-full bg-foreground ring-1 ring-popover"
      style={{ left: `${pace.steadyLeftPercent}%` }}
    />
  );
}

/**
 * The verdict in words, and when a limit used too fast would run out. It takes
 * no color: those say how little is left, which is another matter.
 */
export function QuotaPaceLine({ pace }: { pace: QuotaPace }): ReactElement {
  const { t, i18n } = useUiTranslation();
  const isFast = pace.state === "fast";
  return (
    <>
      <p className={cn("flex items-start gap-1", isFast && "font-medium text-foreground")}>
        {isFast && <Gauge className="mt-0.5 size-3 shrink-0" aria-hidden />}
        <span className="min-w-0">{quotaPaceText(t, pace, i18n.language)}</span>
      </p>
      {pace.emptyAt != null && <EmptyEstimate at={new Date(pace.emptyAt * 1000)} />}
    </>
  );
}

function EmptyEstimate({ at }: { at: Date }): ReactElement {
  const { t, i18n } = useUiTranslation();
  return (
    <p>
      {t("quota.pace.empty", "At this pace, runs out {{relative}}", {
        relative: formatRelative(at, i18n.language),
      })}
      {" · "}
      {formatAbsolute(at, i18n.language)}
    </p>
  );
}
