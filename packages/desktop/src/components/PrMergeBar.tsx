import { useUiTranslation, translateUi } from "@/lib/i18n/ui";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  CircleDashedIcon,
  ClockIcon,
  GitMergeIcon,
  Loader2Icon,
  RefreshCwIcon,
} from "lucide-react";
import { useState, type ComponentProps, type ReactElement } from "react";
import { toast } from "@/lib/toast";
import {
  useDeletePrMerge,
  type MergeAction,
  type PrMergeStatus,
  type PrSummary,
} from "@/api/generated";
import { PrMergeDialog } from "@/components/PrMergeDialog";
import { PR_ICON_STYLE, TONE_TEXT, type PrIndicatorTone } from "@/components/PrStatusIndicators";
import { Button } from "@/components/ui/button";
import { apiErrorMessage } from "@/lib/api-errors";
import {
  cancelLabel,
  mergeActionLabel,
  mergeDetail,
  mergeHeadline,
  readinessTone,
} from "@/lib/pr-merge";
import { cn } from "@/lib/utils";

export interface PrMergeBarProps {
  featureId: number;
  pr: PrSummary;
  status: PrMergeStatus | undefined;
  isLoading: boolean;
  error: string | null;
  onRefetch: () => void;
}

/**
 * The band's last row: can this land, and the button that lands it.
 *
 * Every action goes through the forge and comes back through it — nothing here
 * flips to "merged" on click. The dialog confirms; the forge's answer, then the
 * next status read, is what the row shows.
 */
export function PrMergeBar({
  featureId,
  pr,
  status,
  isLoading,
  error,
  onRefetch,
}: PrMergeBarProps): ReactElement | null {
  const { t } = useUiTranslation();

  if (!status) {
    if (isLoading) {
      return (
        <Row>
          <Loader2Icon
            className="size-3.5 shrink-0 animate-spin text-muted-foreground"
            aria-hidden
          />
          <span className="text-[12px] text-muted-foreground">
            {t("workspace.git.prMergeBar.checkingMergeStatus", "Checking merge status…")}
          </span>
        </Row>
      );
    }
    if (!error) return null;
    return (
      <Row>
        <AlertCircleIcon className="size-3.5 shrink-0 text-destructive" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-[12px] text-destructive" title={error}>
          {error}
        </span>
        <RetryButton onRetry={onRefetch} />
      </Row>
    );
  }

  const tone = readinessTone(status);
  const detail = mergeDetail(status, t);
  return (
    <Row>
      <span className={cn("inline-flex shrink-0", PR_ICON_STYLE[tone])}>
        <ReadinessIcon status={status} />
      </span>
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className={cn("shrink-0 text-[12px] font-medium", headlineClass(tone))}>
          {mergeHeadline(status, t)}
        </span>
        {detail && (
          <span className="min-w-0 truncate text-[11.5px] text-muted-foreground" title={detail}>
            {detail}
          </span>
        )}
      </div>
      {error && (
        // The row above is the last status that loaded; say it may be stale.
        <span className="inline-flex shrink-0 items-center gap-0.5 text-destructive" title={error}>
          <AlertCircleIcon
            className="size-3.5"
            aria-label={t(
              "workspace.git.prMergeBar.mergeStatusMayBeOutOfDate",
              "Merge status may be out of date: {{error}}",
              { error: error },
            )}
          />
          <RetryButton onRetry={onRefetch} />
        </span>
      )}
      <PrMergeActions featureId={featureId} pr={pr} status={status} onDone={onRefetch} />
    </Row>
  );
}

/** What the viewer can do about the merge: ask for it, confirmed in a dialog, or take that back. */
export function PrMergeActions({
  featureId,
  pr,
  status,
  onDone,
  size = "xs",
  variant,
  className,
}: {
  featureId: number;
  pr: PrSummary;
  status: PrMergeStatus;
  onDone: () => void;
} & Pick<ComponentProps<typeof Button>, "size" | "variant" | "className">): ReactElement {
  const { t } = useUiTranslation();
  const [dialogAction, setDialogAction] = useState<MergeAction | null>(null);
  const primary = status.actions[0];
  return (
    <>
      {status.cancellable && (
        <CancelButton
          featureId={featureId}
          status={status}
          onDone={onDone}
          size={size}
          variant={variant === "ghost" ? "ghost" : "outline"}
          className={className}
        />
      )}
      {primary && (
        <Button
          size={size}
          variant={variant}
          className={cn("shrink-0", className)}
          onClick={() => setDialogAction(primary)}
        >
          <GitMergeIcon aria-hidden />
          {mergeActionLabel(primary, status, t)}
        </Button>
      )}
      {dialogAction && (
        <PrMergeDialog
          featureId={featureId}
          pr={pr}
          status={status}
          action={dialogAction}
          open
          onOpenChange={(open) => {
            if (!open) setDialogAction(null);
          }}
          onDone={onDone}
        />
      )}
    </>
  );
}

function Row({ children }: { children: React.ReactNode }): ReactElement {
  return (
    <div className="flex min-h-9 items-center gap-2 border-t border-border/70 px-4 py-1.5">
      {children}
    </div>
  );
}

function RetryButton({ onRetry }: { onRetry: () => void }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      onClick={onRetry}
      aria-label={t("workspace.git.prMergeBar.retryMergeStatus", "Retry merge status")}
      title={t("workspace.git.prMergeBar.retryMergeStatus", "Retry merge status")}
    >
      <RefreshCwIcon aria-hidden />
    </Button>
  );
}

function headlineClass(tone: PrIndicatorTone): string {
  return tone === "neutral" ? "text-foreground" : TONE_TEXT[tone];
}

export function ReadinessIcon({
  status,
  className = "size-3.5 shrink-0",
}: {
  status: PrMergeStatus;
  className?: string;
}): ReactElement {
  if (status.queue_entry || status.auto_merge) {
    return <ClockIcon className={className} aria-hidden />;
  }
  switch (status.readiness) {
    case "ready":
      return <GitMergeIcon className={className} aria-hidden />;
    case "checking":
      return <Loader2Icon className={cn(className, "animate-spin")} aria-hidden />;
    case "blocked":
    case "behind":
    case "conflicts":
      return <AlertTriangleIcon className={className} aria-hidden />;
    case "draft":
    case "closed":
      return <CircleDashedIcon className={className} aria-hidden />;
  }
}

function CancelButton({
  featureId,
  status,
  onDone,
  size,
  variant,
  className,
}: {
  featureId: number;
  status: PrMergeStatus;
  onDone: () => void;
} & Pick<ComponentProps<typeof Button>, "size" | "variant" | "className">): ReactElement {
  const { t } = useUiTranslation();
  const cancel = useDeletePrMerge();
  const label = cancelLabel(status, t);
  const handle = async (): Promise<void> => {
    try {
      await cancel.mutateAsync({
        params: { feature_id: featureId, pr_number: status.pr_number },
      });
      toast.success(
        status.queue_entry
          ? translateUi("workspace.git.prMergeBar.leftQueue", "#{{number}} left the queue", {
              number: status.pr_number,
            })
          : translateUi("workspace.git.prMergeBar.autoMergeCancelled", "Auto-merge cancelled"),
        { scope: { featureId } },
      );
      onDone();
    } catch (err) {
      toast.error(
        apiErrorMessage(
          err,
          status.queue_entry
            ? translateUi(
                "workspace.git.prMergeBar.couldNotLeaveQueue",
                "Could not remove the proposal from the queue",
              )
            : translateUi(
                "workspace.git.prMergeBar.couldNotCancelAutoMerge",
                "Could not cancel auto-merge",
              ),
        ),
        { scope: { featureId } },
      );
    }
  };
  return (
    <Button
      variant={variant}
      size={size}
      className={cn("shrink-0", className)}
      disabled={cancel.isPending}
      onClick={() => void handle()}
    >
      {cancel.isPending && <Loader2Icon className="animate-spin" aria-hidden />}
      {label}
    </Button>
  );
}
