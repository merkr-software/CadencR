import { useMemo, type ReactElement } from "react";
import { CalendarClock, Loader2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useDismissQuotaPause, useScheduleQuotaResume, type QuotaPause } from "@/api/generated";
import { StackSection } from "@/components/composer/ComposerStack";
import { Button } from "@/components/ui/button";
import { useCountdownTick } from "@/hooks/useCountdownTick";
import { toastError } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { getProviderMetadata } from "@/lib/providers";
import { invalidateQuotas } from "@/lib/quota/invalidate";
import { formatAbsolute, formatRelative } from "@/lib/schedules/format";
import { invalidateScheduleLists } from "@/lib/schedules/invalidate";

/**
 * A usage limit ended this conversation's last turn. Offers to resume it once
 * the limit has reset; nothing resumes unless the user accepts here.
 */
export function QuotaPauseCard({ pause }: { pause: QuotaPause }): ReactElement {
  const { t, i18n } = useUiTranslation();
  const client = useQueryClient();
  const settled = () => invalidateQuotas(client, { featureId: pause.feature_id });
  const failed = (error: unknown) => {
    toastError(error, t("quota.pause.failed", "Couldn't save your choice. Try again."));
    // Another device may have answered it.
    settled();
  };
  const resume = useScheduleQuotaResume({
    mutation: {
      onSuccess: () => {
        settled();
        invalidateScheduleLists(client);
      },
      onError: failed,
    },
  });
  const dismiss = useDismissQuotaPause({ mutation: { onSuccess: settled, onError: failed } });
  const busy = resume.isPending || dismiss.isPending;
  const reset = useMemo(() => new Date(pause.resets_at * 1000), [pause.resets_at]);
  useCountdownTick(reset);
  const isPast = reset.getTime() <= Date.now();
  const when = formatAbsolute(reset, i18n.language);
  const provider = getProviderMetadata(pause.provider)?.label ?? pause.provider;
  const title = t("quota.pause.title", "Usage limit reached");

  return (
    <StackSection
      tone="attention"
      label={title}
      data-quota-pause
      icon={<CalendarClock />}
      title={title}
      hint={provider}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-background/60 px-2 py-1.5">
        <p className="min-w-[min(16rem,100%)] flex-1 text-xs leading-5 text-muted-foreground">
          {isPast
            ? t(
                "quota.pause.past",
                "The limit has reset. The agent can pick up where it was stopped.",
              )
            : t(
                "quota.pause.upcoming",
                "The agent was stopped. The limit resets {{relative}} ({{when}}); it can then pick up where it left off.",
                { relative: formatRelative(reset, i18n.language), when },
              )}
        </p>
        <span className="flex shrink-0 items-center gap-1.5">
          <Button
            variant="ghost"
            size="xs"
            className="phone:h-11 phone:px-3"
            disabled={busy}
            onClick={() => dismiss.mutate({ featureId: pause.feature_id })}
          >
            {t("quota.pause.dismiss", "Not now")}
          </Button>
          <Button
            size="xs"
            className="phone:h-11 phone:px-3"
            disabled={busy}
            onClick={() =>
              resume.mutate({
                featureId: pause.feature_id,
                data: {
                  prompt: t(
                    "quota.pause.prompt",
                    "The usage limit that stopped you has reset. Pick up where you left off.",
                  ),
                },
              })
            }
          >
            {resume.isPending && <Loader2 className="animate-spin" />}
            {isPast
              ? t("quota.pause.resumeNow", "Resume now")
              : t("quota.pause.resume", "Resume after the reset")}
          </Button>
        </span>
      </div>
    </StackSection>
  );
}

/** Whether there is an offer could not be read: say so rather than hide it. */
export function QuotaPauseUnread({
  retrying,
  onRetry,
}: {
  retrying: boolean;
  onRetry: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const label = t(
    "quota.pause.checkFailed",
    "Couldn't check whether a usage limit stopped this conversation.",
  );
  return (
    <StackSection tone="attention" label={label}>
      <div role="alert" className="flex items-center gap-3 px-2 py-1 text-xs">
        <p className="min-w-0 flex-1 text-muted-foreground">{label}</p>
        <Button
          variant="ghost"
          size="xs"
          className="phone:h-11 phone:px-3"
          disabled={retrying}
          onClick={onRetry}
        >
          {retrying && <Loader2 className="animate-spin" />}
          {t("common.retry", "Retry")}
        </Button>
      </div>
    </StackSection>
  );
}
