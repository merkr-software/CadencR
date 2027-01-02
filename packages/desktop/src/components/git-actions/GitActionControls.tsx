/**
 * The header's split primary/menu control (the phone layout reaches the same
 * actions from its conversation sheet, `PhoneFeatureMoreSheet`).
 *
 * Whenever a commit or push is streaming in the background the primary
 * slot is replaced by an activity button that reopens that run's dialog —
 * the only way back into output the user chose to background.
 */
import { memo, type ReactElement } from "react";
import { CircleAlert, ChevronDown, GitCommit, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  SPLIT_BUTTON_CLASS,
  SPLIT_MENU_CLASS,
  SPLIT_PRIMARY_CLASS,
} from "@/components/ui/split-button";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { guideAnchor } from "@/lib/guides/guide-anchor";
import { gitActionIcon } from "./GitActionPopover";
import {
  GitActionPopoverContent,
  refreshingGitStatusLabel,
  retryGitStatusLabel,
  type GitStatusRetry,
} from "./GitActionPopoverContent";
import {
  activeGitActivity,
  gitActivityHint,
  gitActivityLabel,
  type ActivityAction,
  type GitActivities,
  type GitActivity,
} from "./gitActivity";
import type { GitAction, GitActionState } from "./useGitAction";

export interface GitActionControlsProps {
  featureId: number;
  state: GitActionState;
  activities: GitActivities;
  statusRetry: GitStatusRetry;
  popoverOpen: boolean;
  onPopoverOpenChange: (open: boolean) => void;
  onAction: (action: GitAction) => void;
}

export function GitActionControls({
  featureId,
  state,
  activities,
  statusRetry,
  popoverOpen,
  onPopoverOpenChange,
  onAction,
}: GitActionControlsProps): ReactElement {
  const { t } = useUiTranslation();
  const gitActionsKeys = useShortcutKeys("git-actions");
  const active = activeGitActivity(activities);
  const primaryAction = active?.action ?? state.primary;
  // While a status is re-read, the action shown before keeps its icon (disabled).
  const drawnAction = primaryAction ?? state.revalidating ?? null;
  const retrying = !!statusRetry.issue && statusRetry.pending;
  const spinning = retrying || state.updatePending;
  const PrimaryIcon = spinning
    ? Loader2
    : statusRetry.issue
      ? CircleAlert
      : drawnAction
        ? gitActionIcon(drawnAction)
        : GitCommit;
  const primaryDisabled = statusRetry.issue ? retrying : primaryAction === null;
  return (
    <div {...guideAnchor("git.actions")} className={SPLIT_BUTTON_CLASS}>
      {active ? (
        <GitActivityButton action={active.action} activity={active.activity} onSelect={onAction} />
      ) : (
        <Button
          variant="outline"
          size="xs"
          className={cn(
            SPLIT_PRIMARY_CLASS,
            // Inert while its status is re-read, but not dimmed: it should not flash for that.
            state.revalidating !== undefined && "disabled:text-foreground",
          )}
          disabled={primaryDisabled}
          onClick={
            statusRetry.issue ? statusRetry.run : () => primaryAction && onAction(primaryAction)
          }
          title={
            statusRetry.issue
              ? `${statusRetry.issue.detail}\n${retryGitStatusLabel(t)}`
              : primaryDisabled
                ? (state.disabled.commit ?? state.label)
                : state.label
          }
          aria-live="polite"
          aria-busy={state.revalidating !== undefined}
        >
          <PrimaryIcon
            className={cn(
              "size-3.5",
              spinning && "animate-spin",
              statusRetry.issue && !spinning && "text-destructive",
            )}
          />
          <span>
            {retrying ? refreshingGitStatusLabel(t) : (statusRetry.issue?.label ?? state.label)}
          </span>
          <PrimaryCount count={state.primaryCount} statusRetry={statusRetry} />
        </Button>
      )}
      <Popover open={popoverOpen} onOpenChange={onPopoverOpenChange}>
        <ShortcutTooltip
          label={t("workspace.git.gitActionControls.gitActions", "Git actions")}
          keys={gitActionsKeys}
        >
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              size="xs"
              className={SPLIT_MENU_CLASS}
              aria-label={t("workspace.git.gitActionControls.moreGitActions", "More git actions")}
            >
              <ChevronDown className="size-3.5" />
            </Button>
          </PopoverTrigger>
        </ShortcutTooltip>
        <PopoverContent align="end" className="w-80 p-0">
          <GitActionPopoverContent
            featureId={featureId}
            state={state}
            activities={activities}
            statusRetry={statusRetry}
            onPick={onAction}
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}

/** How much the primary action covers. Its row in the menu says it in words. */
function PrimaryCount({
  count,
  statusRetry,
}: {
  count: number;
  statusRetry: GitStatusRetry;
}): ReactElement | null {
  if (count === 0 || statusRetry.issue) return null;
  return (
    <span aria-hidden className="text-muted-foreground tabular-nums">
      {count}
    </span>
  );
}

interface GitActivityButtonProps {
  action: ActivityAction;
  activity: Exclude<GitActivity, null>;
  onSelect: (action: ActivityAction) => void;
}

const GitActivityButton = memo(function GitActivityButton({
  action,
  activity,
  onSelect,
}: GitActivityButtonProps): ReactElement {
  const { t } = useUiTranslation();
  const running = activity === "running";
  return (
    <Button
      variant="outline"
      size="xs"
      className={SPLIT_PRIMARY_CLASS}
      onClick={() => onSelect(action)}
      aria-live="polite"
      title={gitActivityHint(action, activity, t)}
    >
      {running ? (
        <Loader2 className="size-3.5 animate-spin" />
      ) : (
        <CircleAlert className="size-3.5 text-destructive" />
      )}
      <span className={running ? undefined : "text-destructive"}>
        {gitActivityLabel(action, activity, t)}
      </span>
    </Button>
  );
});
