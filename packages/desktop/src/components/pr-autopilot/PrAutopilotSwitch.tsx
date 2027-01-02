import { useId, type ReactElement } from "react";
import { BotIcon, Loader2Icon, RotateCwIcon } from "lucide-react";
import type { PrAutopilot } from "@/api/generated";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { usePrAutopilotControl } from "@/hooks/usePrAutopilotControl";
import { useUiTranslation } from "@/lib/i18n/ui";
import { isOpenPr, type ThreadPr } from "@/lib/thread-prs";
import { cn } from "@/lib/utils";
import {
  refreshPrAutopilots,
  selectPrAutopilotOf,
  usePrAutopilotStore,
} from "@/stores/pr-autopilot-store";
import { prAutopilotCopy } from "./pr-autopilot-copy";

const META_CLASS = "text-[11.5px] leading-4 text-muted-foreground";

interface PrAutopilotSwitchProps {
  featureId: number;
  entry: ThreadPr;
  /** The surface already says where it stands: only the switch and its terms are left. */
  told?: boolean;
  /** The surface already says that the forge does not answer. */
  forgeErrorShown?: boolean;
  className?: string;
}

/**
 * Has the conversation's agent look after its pull request: the switch, what
 * turning it on allows, and where it stands. Nothing for a pull request that is
 * over, or on a branch the agent does not have in its folder.
 */
export function PrAutopilotSwitch({
  featureId,
  entry,
  told = false,
  forgeErrorShown = false,
  className,
}: PrAutopilotSwitchProps): ReactElement | null {
  const { t } = useUiTranslation();
  const id = useId();
  const autopilot = usePrAutopilotStore(selectPrAutopilotOf(featureId, entry.pr.number));
  const loaded = usePrAutopilotStore((state) => state.loaded);
  const error = usePrAutopilotStore((state) => state.error);
  const control = usePrAutopilotControl(featureId, entry.pr.number, autopilot);
  if (!isOpenPr(entry.pr) || (!entry.isCurrent && !autopilot)) return null;
  const repeats = told || (forgeErrorShown && autopilot?.reason === "forge_unavailable");
  const busy = (!loaded && !error) || control.isPending;
  return (
    <div
      data-pr-autopilot={autopilot?.state ?? "off"}
      className={cn("relative min-w-0", className)}
    >
      <div className="flex min-h-7 items-center gap-2 phone:min-h-11">
        <BotIcon
          aria-hidden
          className={cn(
            "size-4 shrink-0",
            autopilot ? "text-[var(--acc-cyan)]" : "text-muted-foreground",
          )}
        />
        <label
          htmlFor={`${id}-switch`}
          className="min-w-0 flex-1 cursor-pointer text-[12.5px] leading-4"
        >
          {t("prAutopilot.label", "The agent takes care of CI")}
        </label>
        <Attempts autopilot={autopilot} />
        {busy && (
          <Loader2Icon
            role="status"
            aria-label={t("common.loading", "Loading…")}
            className="size-3.5 shrink-0 animate-spin text-muted-foreground"
          />
        )}
        <Switch
          id={`${id}-switch`}
          aria-describedby={`${id}-terms`}
          className="phone:hit-area"
          checked={autopilot !== undefined}
          disabled={busy || (error !== null && !autopilot)}
          onCheckedChange={(on) => (on ? control.enable() : control.stop())}
        />
      </div>
      <div className="pl-6">
        {error ? (
          <Unread error={error} />
        ) : (
          // Agreed to once it is on: only a screen reader still needs them there.
          <p id={`${id}-terms`} className={autopilot ? "sr-only" : cn(META_CLASS, "break-words")}>
            {t(
              "prAutopilot.terms",
              "When a check fails, it fixes the code, commits and pushes to {{branch}} only. You merge. Works while Cadencr is open.",
              { branch: autopilot?.branch ?? entry.pr.source_branch },
            )}
          </p>
        )}
        {autopilot && !repeats && (
          <Standing autopilot={autopilot} red={entry.ci?.state === "failing"} control={control} />
        )}
      </div>
    </div>
  );
}

function Attempts({ autopilot }: { autopilot: PrAutopilot | undefined }): ReactElement | null {
  const { t } = useUiTranslation();
  if (!autopilot || autopilot.attempts === 0) return null;
  // The reason it handed back says the same.
  if (autopilot.reason === "attempts_exhausted") return null;
  return (
    <span className={cn(META_CLASS, "shrink-0 tabular-nums")}>
      {t("prAutopilot.attempt", "Attempt {{number, number}} of {{total, number}}", {
        number: autopilot.attempts,
        total: autopilot.max_attempts,
      })}
    </span>
  );
}

function Standing({
  autopilot,
  red,
  control,
}: {
  autopilot: PrAutopilot;
  red: boolean;
  control: ReturnType<typeof usePrAutopilotControl>;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const copy = prAutopilotCopy(autopilot, red, t);
  if (!copy) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1.5">
      <p role="status" className="min-w-40 flex-1 text-[12px] leading-4 text-foreground">
        {copy.title}
        {copy.detail && (
          <span className="line-clamp-3 break-words text-muted-foreground" title={copy.detail}>
            {copy.detail}
          </span>
        )}
      </p>
      {autopilot.state === "handed_over" && (
        <ResumeAutopilotButton
          size="xs"
          variant="outline"
          className="phone:hit-area"
          disabled={control.isPending}
          onResume={control.resume}
        />
      )}
    </div>
  );
}

/** Sends the agent back to work, with all its attempts. */
export function ResumeAutopilotButton({
  onResume,
  disabled,
  ...style
}: {
  onResume: () => void;
  disabled: boolean;
} & Pick<React.ComponentProps<typeof Button>, "size" | "variant" | "className">): ReactElement {
  const { t } = useUiTranslation();
  return (
    <Button type="button" {...style} disabled={disabled} onClick={onResume}>
      {disabled ? (
        <Loader2Icon className="animate-spin" aria-hidden />
      ) : (
        <RotateCwIcon aria-hidden />
      )}
      {t("prAutopilot.resume", "Let it try again")}
    </Button>
  );
}

function Unread({ error }: { error: string }): ReactElement {
  const { t } = useUiTranslation();
  const refreshing = usePrAutopilotStore((state) => state.refreshing);
  return (
    <p
      role="alert"
      title={error}
      className="flex flex-wrap items-center gap-x-2 text-[11.5px] text-destructive"
    >
      {t("prAutopilot.unread", "Couldn't read whether the agent takes care of it")}
      <Button
        type="button"
        size="xs"
        variant="ghost"
        disabled={refreshing}
        onClick={() => void refreshPrAutopilots()}
      >
        {t("common.retry", "Retry")}
      </Button>
    </p>
  );
}
