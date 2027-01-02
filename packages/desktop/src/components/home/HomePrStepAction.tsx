import { useState, type ReactElement } from "react";
import {
  ArrowUpIcon,
  CheckIcon,
  ExternalLinkIcon,
  Loader2Icon,
  RefreshCwIcon,
  SendIcon,
} from "lucide-react";
import { getPrCiBrief } from "@/api/generated";
import { useGitActionDisabledReason } from "@/components/git-actions/useGitActionDisabledReason";
import { ResumeAutopilotButton } from "@/components/pr-autopilot/PrAutopilotSwitch";
import { PrApprovalsFact } from "@/components/PrApprovalsFact";
import { PrMergeActions } from "@/components/PrMergeBar";
import { Button } from "@/components/ui/button";
import type { PrStepKind } from "@/lib/home/pr-steps";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { formatTargetUpdateForAgent } from "@/lib/pr-agent-briefs";
import { openPullRequestExternally } from "@/lib/pr-merge";
import { toast } from "@/lib/toast";
import type { PrStepSubject } from "./home-pr-copy";
import { PR_STEP_BUTTON, type PrStepButtonStyle } from "./HomePrStep";
import type { HomeNavigation } from "./useHomeNavigation";

/** How the review reaches the agent. */
export interface PrReviewHandoff {
  /** Its threads are still being read. */
  isLoading: boolean;
  /** Undefined when no thread is there to send: the review is then read in the Git tab. */
  send: (() => void) | undefined;
}

export interface HomePrStepActionProps extends PrStepSubject {
  kind: PrStepKind;
  featureId: number;
  navigation: HomeNavigation;
  review: PrReviewHandoff;
  /** The step to take now, as opposed to one after it. */
  next: boolean;
  /** The agent has just been given this step. */
  handed: boolean;
  onHand: () => void;
  /** Given back by the agent that looks after the checks: how to send it again. */
  resume?: { onResume: () => void; disabled: boolean };
}

/** What the user can do about a step, from here. */
export function HomePrStepAction(props: HomePrStepActionProps): ReactElement | null {
  const { kind, entry, featureId, merge, navigation, next, onHand, review } = props;
  const style = PR_STEP_BUTTON[next ? "next" : "later"];
  const ask = (message: string): void => {
    navigation.askAgent(message);
    onHand();
  };
  if (props.handed) return <Handed />;
  switch (kind) {
    case "resolve_conflicts":
      return <AskButton style={style} onAsk={() => ask(formatTargetUpdateForAgent(entry, true))} />;
    case "fix_ci":
      return props.resume ? (
        <ResumeAutopilotButton {...style} {...props.resume} />
      ) : (
        <FixCiButton style={style} featureId={featureId} number={entry.pr.number} onAsk={ask} />
      );
    case "address_review":
      return <ReviewButton {...{ style, review, onHand, entry, navigation }} />;
    case "update":
      return entry.isCurrent ? (
        <GitButton action="update" {...{ style, featureId, navigation }} />
      ) : (
        <AskButton style={style} onAsk={() => ask(formatTargetUpdateForAgent(entry, false))} />
      );
    case "push":
      return <GitButton action="push" {...{ style, featureId, navigation }} />;
    case "mark_ready":
      return <OpenOnForgeButton entry={entry} style={style} />;
    case "checks":
      return null;
    case "approval":
      return merge.status && merge.status.approvals.reviewers.length > 0 ? (
        <PrApprovalsFact approvals={merge.status.approvals} />
      ) : null;
    case "merge":
      if (merge.errorMessage && !merge.status) {
        return <RetryButton style={style} onRetry={merge.refetch} />;
      }
      return merge.status ? (
        <PrMergeActions
          key={entry.pr.number}
          featureId={featureId}
          pr={entry.pr}
          status={merge.status}
          onDone={merge.refetch}
          {...style}
        />
      ) : null;
  }
}

function AskButton({
  style,
  onAsk,
  loading = false,
}: {
  style: PrStepButtonStyle;
  onAsk: () => void;
  loading?: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <Button type="button" {...style} disabled={loading} onClick={onAsk}>
      {loading ? <Loader2Icon className="animate-spin" aria-hidden /> : <SendIcon aria-hidden />}
      {t("workspace.git.featurePrComments.sendToAgent", "Send to agent")}
    </Button>
  );
}

/** The service words the request: the same one the agent gets when it looks after the checks. */
function FixCiButton({
  style,
  featureId,
  number,
  onAsk,
}: {
  style: PrStepButtonStyle;
  featureId: number;
  number: number;
  onAsk: (message: string) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const [loading, setLoading] = useState(false);
  const ask = async (): Promise<void> => {
    setLoading(true);
    try {
      const { text } = await getPrCiBrief({ feature_id: featureId, pr_number: number });
      onAsk(text);
    } catch (error) {
      toast.error(
        t("workspace.home.pullRequests.ciBriefFailed", "Couldn't gather the failing checks"),
        { description: apiErrorMessage(error, String(error)) },
      );
    } finally {
      setLoading(false);
    }
  };
  return <AskButton style={style} loading={loading} onAsk={() => void ask()} />;
}

function RetryButton({
  style,
  onRetry,
}: {
  style: PrStepButtonStyle;
  onRetry: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <Button type="button" {...style} variant="secondary" onClick={onRetry}>
      <RefreshCwIcon aria-hidden />
      {t("common.retry", "Retry")}
    </Button>
  );
}

/** In place of the button, until the agent has worked on it. */
function Handed(): ReactElement {
  const { t } = useUiTranslation();
  return (
    <span
      role="status"
      className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground/70"
    >
      <CheckIcon aria-hidden className="size-3.5 text-[var(--acc-green)]" />
      {t("workspace.home.pullRequests.sentToAgent", "Sent to the agent")}
    </span>
  );
}

function ReviewButton({
  style,
  review,
  onHand,
  entry,
  navigation,
}: Pick<HomePrStepActionProps, "review" | "onHand" | "entry" | "navigation"> & {
  style: PrStepButtonStyle;
}): ReactElement {
  const { t } = useUiTranslation();
  const { send, isLoading } = review;
  if (send || isLoading) {
    return (
      <AskButton
        style={style}
        loading={!send}
        onAsk={() => {
          send?.();
          onHand();
        }}
      />
    );
  }
  return (
    <Button
      type="button"
      {...style}
      onClick={() => navigation.openPr(entry.isCurrent ? null : entry.pr.number)}
    >
      {t("workspace.home.pullRequests.seeReview", "See the review")}
    </Button>
  );
}

function GitButton({
  action,
  style,
  featureId,
  navigation,
}: {
  action: "push" | "update";
  style: PrStepButtonStyle;
  featureId: number;
  navigation: HomeNavigation;
}): ReactElement {
  const { t } = useUiTranslation();
  const disabledReason = useGitActionDisabledReason(featureId, action);
  const Icon = action === "push" ? ArrowUpIcon : RefreshCwIcon;
  return (
    // A disabled button takes no pointer: its reason hangs on what holds it.
    <span title={disabledReason ?? undefined}>
      <Button
        type="button"
        {...style}
        disabled={disabledReason !== null}
        onClick={() => navigation.runGit(action)}
      >
        <Icon aria-hidden />
        {action === "push"
          ? t("workspace.git.useGitAction.push", "Push")
          : t("workspace.git.useGitAction.update", "Update")}
      </Button>
    </span>
  );
}

function OpenOnForgeButton({
  entry,
  style,
}: Pick<HomePrStepActionProps, "entry"> & { style: PrStepButtonStyle }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <Button
      type="button"
      {...style}
      title={t("workspace.home.pullRequests.openInBrowser", "Open in the browser")}
      onClick={() => void openPullRequestExternally(entry.pr)}
    >
      <ExternalLinkIcon aria-hidden />
      {t("workspace.git.prStatusBand.open", "Open")}
    </Button>
  );
}
