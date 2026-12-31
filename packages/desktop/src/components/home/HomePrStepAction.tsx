import type { ComponentProps, ReactElement } from "react";
import {
  ArrowUpIcon,
  CheckIcon,
  ExternalLinkIcon,
  Loader2Icon,
  RefreshCwIcon,
  SendIcon,
} from "lucide-react";
import { useGitActionDisabledReason } from "@/components/git-actions/useGitActionDisabledReason";
import { PrApprovalsFact } from "@/components/PrApprovalsFact";
import { PrMergeActions } from "@/components/PrMergeBar";
import { Button } from "@/components/ui/button";
import type { PrStepKind } from "@/lib/home/pr-steps";
import { useUiTranslation } from "@/lib/i18n/ui";
import { formatFailingChecksForAgent, formatTargetUpdateForAgent } from "@/lib/pr-agent-briefs";
import { openPullRequestExternally } from "@/lib/pr-merge";
import type { PrStepSubject } from "./home-pr-copy";
import type { HomeNavigation } from "./useHomeNavigation";

type StepButtonStyle = Pick<ComponentProps<typeof Button>, "size" | "variant" | "className">;

/** The next step's button leads; the ones after it wait their turn. */
const NEXT_BUTTON: StepButtonStyle = { size: "sm", className: "text-[13px] phone:h-11" };
const LATER_BUTTON: StepButtonStyle = {
  size: "xs",
  variant: "ghost",
  // Its label ends where the lines do.
  className: "-mr-1.5 px-1.5 phone:h-11",
};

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
}

/** What the user can do about a step, from here. */
export function HomePrStepAction(props: HomePrStepActionProps): ReactElement | null {
  const { kind, entry, featureId, merge, navigation, next, onHand, review } = props;
  const style = next ? NEXT_BUTTON : LATER_BUTTON;
  const ask = (message: string): void => {
    navigation.askAgent(message);
    onHand();
  };
  if (props.handed) return <Handed />;
  switch (kind) {
    case "resolve_conflicts":
      return <AskButton style={style} onAsk={() => ask(formatTargetUpdateForAgent(entry, true))} />;
    case "fix_ci":
      return <AskButton style={style} onAsk={() => ask(formatFailingChecksForAgent(entry))} />;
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
  style: StepButtonStyle;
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

function RetryButton({
  style,
  onRetry,
}: {
  style: StepButtonStyle;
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
  style: StepButtonStyle;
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
  style: StepButtonStyle;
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
}: Pick<HomePrStepActionProps, "entry"> & { style: StepButtonStyle }): ReactElement {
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
