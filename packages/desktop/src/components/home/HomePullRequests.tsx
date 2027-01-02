import type { ReactElement } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  ExternalLinkIcon,
  GitMergeIcon,
  GitPullRequestArrowIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  PlugIcon,
  type LucideIcon,
} from "lucide-react";
import type { GitStatusSnapshot, PrStatusSnapshot } from "@/api/generated";
import { ActivityTime } from "@/components/ActivityTime";
import { ForgeImageScope } from "@/components/ForgeImage";
import { createProposalLabel } from "@/components/git-actions/pull-request/pullRequestLabels";
import { useFollowedProposal } from "@/components/git-actions/useFollowedProposal";
import { useGitActionDisabledReason } from "@/components/git-actions/useGitActionDisabledReason";
import {
  PR_ICON_STYLE,
  prIndicatorTone,
  prStatusFacts,
  TONE_TEXT,
} from "@/components/PrStatusIndicators";
import { Button } from "@/components/ui/button";
import { canPropose, leadPr, prSteps } from "@/lib/home/pr-steps";
import { useUiTranslation } from "@/lib/i18n/ui";
import { openPullRequestExternally } from "@/lib/pr-merge";
import { FORGE_SETTINGS_ANCHOR } from "@/lib/settings-anchors";
import { isOpenPr, snapshotError, threadPrs, type ThreadPr } from "@/lib/thread-prs";
import { cn } from "@/lib/utils";
import { useHomeDetail } from "@/stores/home-details-store";
import { selectGitDisplayStatus, useGitStatusStore } from "@/stores/useGitStatusStore";
import { selectPrAutopilot, usePrAutopilotStore } from "@/stores/pr-autopilot-store";
import { selectPrStatus, usePrStatusStore } from "@/stores/usePrStatusStore";
import { prStepCopy } from "./home-pr-copy";
import { HOME_META_CLASS, HOME_ROW_CLASS, HOME_ROW_INDENT_CLASS } from "./home-row";
import { HomeDisclosure } from "./HomeDisclosure";
import { HomePrPlan } from "./HomePrPlan";
import { HomePrLaterStep, HomePrNextStep, PR_STEP_BUTTON } from "./HomePrStep";
import { HomeError, HomeSection, type HomeSectionProps } from "./HomeSection";
import type { HomeNavigation } from "./useHomeNavigation";

/**
 * The conversation's pull requests, as what they ask of the user: the one that
 * needs them first, with its next step; the other open ones, folded on theirs;
 * then the ones that are over.
 */
export function HomePullRequests(props: HomeSectionProps): ReactElement {
  const { conversation, navigation } = props;
  const { t } = useUiTranslation();
  const { featureId } = conversation;
  const snapshot = usePrStatusStore(selectPrStatus(featureId));
  const git = useGitStatusStore(selectGitDisplayStatus(featureId));
  const followed = useFollowedProposal(featureId, git);
  const prs = threadPrs(snapshot);
  const lead = leadPr(snapshot, usePrAutopilotStore(selectPrAutopilot(featureId)));
  const others = prs.filter((entry) => entry.pr.number !== lead?.pr.number);
  const first = lead ?? prs[0];
  const error = snapshotError(snapshot);
  const setUp = snapshot?.setup_required === true && prs.length === 0;
  return (
    <ForgeImageScope featureId={featureId}>
      <HomeSection
        id="pull-requests"
        tone={first && PR_ICON_STYLE[prIndicatorTone(first)]}
        count={prs.length > 1 ? prs.length : undefined}
        aside={lead && <OpenInBrowser entry={lead} />}
        openLabel={t("workspace.home.pullRequests.open", "Open the pull request in the Git tab")}
        onOpen={() => navigation.openPr(prNumberToOpen(first))}
      >
        {setUp ? <ConnectForge reason={error} /> : error && <HomeError message={error} />}
        {snapshot && lead && (
          <div data-home-pr={lead.pr.number}>
            <LeadTitle entry={lead} navigation={navigation} />
            <HomePrPlan
              // What was given to the agent for one is not for the next.
              key={lead.pr.number}
              {...props}
              snapshot={snapshot}
              entry={lead}
              unpushed={unpushed(lead, git)}
            />
          </div>
        )}
        {git && !setUp && !followed && canPropose(git, snapshot) && (
          <ProposeBranch featureId={featureId} git={git} navigation={navigation} next={!lead} />
        )}
        {snapshot && <OtherPrs {...props} snapshot={snapshot} entries={others} />}
      </HomeSection>
    </ForgeImageScope>
  );
}

function prNumberToOpen(entry: ThreadPr | undefined): number | null {
  return entry && !entry.isCurrent ? entry.pr.number : null;
}

function unpushed({ isCurrent }: ThreadPr, git: GitStatusSnapshot | undefined): number {
  return isCurrent ? (git?.ahead_of_remote ?? 0) : 0;
}

function OpenInBrowser({ entry }: { entry: ThreadPr }): ReactElement {
  const { t } = useUiTranslation();
  const label = t("workspace.home.pullRequests.openInBrowser", "Open in the browser");
  return (
    <Button
      type="button"
      size="icon-xs"
      variant="ghost"
      aria-label={label}
      title={label}
      className="-mr-1.5 text-muted-foreground phone:-mr-[15px] phone:size-11"
      onClick={() => void openPullRequestExternally(entry.pr)}
    >
      <ExternalLinkIcon className="size-3.5" />
    </Button>
  );
}

function LeadTitle({
  entry,
  navigation,
}: {
  entry: ThreadPr;
  navigation: HomeNavigation;
}): ReactElement {
  return (
    <button
      type="button"
      onClick={() => navigation.openPr(prNumberToOpen(entry))}
      className={cn(HOME_ROW_CLASS, HOME_ROW_INDENT_CLASS, "items-baseline py-1")}
    >
      <span className="min-w-0 flex-1">
        <span className="line-clamp-3 text-[13px] font-medium text-pretty">
          <PrName entry={entry} />
        </span>
        {!entry.isCurrent && (
          <span className={cn("block truncate font-mono", HOME_META_CLASS)}>{entry.branch}</span>
        )}
      </span>
      <ActivityTime iso={entry.pr.updated_at} className={cn("shrink-0", HOME_META_CLASS)} />
    </button>
  );
}

function PrName({ entry }: { entry: ThreadPr }): ReactElement {
  const { pr } = entry;
  return (
    <>
      {pr.title}{" "}
      <span
        className={cn(
          "font-mono text-xs font-semibold whitespace-nowrap tabular-nums",
          TONE_TEXT[prIndicatorTone(entry)],
        )}
      >
        #{pr.number}
      </span>
    </>
  );
}

const STATE_ICON: Record<ThreadPr["pr"]["state"], LucideIcon> = {
  open: GitPullRequestIcon,
  draft: GitPullRequestDraftIcon,
  merged: GitMergeIcon,
  closed: GitPullRequestClosedIcon,
};

/** The other branches' pull requests, open ones first. */
function OtherPrs({
  entries,
  ...props
}: HomeSectionProps & {
  snapshot: PrStatusSnapshot;
  entries: readonly ThreadPr[];
}): ReactElement | null {
  if (entries.length === 0) return null;
  const sorted = entries.toSorted((a, b) => Number(isOpenPr(b.pr)) - Number(isOpenPr(a.pr)));
  return (
    <ul>
      {sorted.map((entry) => (
        <li key={entry.pr.number} data-home-pr={entry.pr.number}>
          {isOpenPr(entry.pr) ? (
            <OpenPr {...props} entry={entry} />
          ) : (
            <button
              type="button"
              onClick={() => props.navigation.openPr(prNumberToOpen(entry))}
              className={HOME_ROW_CLASS}
            >
              <PrSummaryLine entry={entry} status={prStatusFacts(entry)[0]?.label} />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Another open pull request: the step it is at, and the whole of it once unfolded. */
function OpenPr({
  entry,
  ...props
}: HomeSectionProps & { snapshot: PrStatusSnapshot; entry: ThreadPr }): ReactElement {
  const { t } = useUiTranslation();
  const [open, toggle] = useHomeDetail(props.conversation.featureId, `pr:${entry.pr.number}`);
  const facts = { unpushed: 0, merge: undefined };
  const [next] = prSteps(entry, facts);
  const status =
    next && next !== "merge"
      ? prStepCopy(next, { entry, unpushed: 0, merge: UNREAD_MERGE }, t).title
      : prStatusFacts(entry)[0]?.label;
  return (
    <HomeDisclosure
      open={open}
      onToggle={toggle}
      summary={<PrSummaryLine entry={entry} status={open ? undefined : status} />}
    >
      {open && <HomePrPlan {...props} entry={entry} unpushed={0} />}
    </HomeDisclosure>
  );
}

/** A folded pull request does not ask the forge how it can merge. */
const UNREAD_MERGE = {
  status: undefined,
  isLoading: false,
  errorMessage: null,
  refetch: (): void => {},
};

function PrSummaryLine({
  entry,
  status,
}: {
  entry: ThreadPr;
  status: string | undefined;
}): ReactElement {
  const { pr } = entry;
  const tone = prIndicatorTone(entry);
  const StateIcon = STATE_ICON[pr.state];
  return (
    <>
      <StateIcon aria-hidden className={cn("size-4 shrink-0", PR_ICON_STYLE[tone])} />
      <span title={pr.title} className="min-w-12 flex-1 truncate">
        {pr.title}
      </span>
      {status && (
        <span
          title={status}
          className={cn(
            "min-w-0 truncate first-letter:uppercase",
            HOME_META_CLASS,
            TONE_TEXT[tone],
          )}
        >
          {status}
        </span>
      )}
      <span className={cn("shrink-0 font-mono", HOME_META_CLASS)}>#{pr.number}</span>
    </>
  );
}

/** Work the target does not have yet, and no pull request to bring it there. */
function ProposeBranch({
  featureId,
  git,
  navigation,
  next,
}: {
  featureId: number;
  git: GitStatusSnapshot;
  navigation: HomeNavigation;
  next: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const disabledReason = useGitActionDisabledReason(featureId, "pr");
  const step = {
    icon: <GitPullRequestArrowIcon className="size-4" />,
    tone: "ready" as const,
    title: t(
      "workspace.home.pullRequests.aheadOf",
      "{{count, number}} commits ahead of {{branch}}",
      {
        count: git.ahead_of_target,
        branch: git.target_branch,
        defaultValue_one: "{{count, number}} commit ahead of {{branch}}",
      },
    ),
    detail: disabledReason ?? t("workspace.home.pullRequests.notProposed", "Not proposed yet"),
    action: (
      <Button
        type="button"
        {...PR_STEP_BUTTON[next ? "next" : "later"]}
        disabled={disabledReason !== null}
        onClick={() => navigation.runGit("pr")}
      >
        {createProposalLabel(git.action_label, t)}
      </Button>
    ),
  };
  return next ? (
    <HomePrNextStep {...step} />
  ) : (
    <ul>
      <HomePrLaterStep {...step} />
    </ul>
  );
}

/** The forge answers nothing until the user connects it. */
function ConnectForge({ reason }: { reason: string | null }): ReactElement {
  const { t } = useUiTranslation();
  const navigate = useNavigate();
  return (
    <HomePrNextStep
      icon={<PlugIcon className="size-4" />}
      tone="ready"
      title={t("workspace.git.featurePrView.connectThisRemote", "Connect this remote")}
      detail={reason}
      action={
        <Button
          type="button"
          {...PR_STEP_BUTTON.next}
          onClick={() =>
            void navigate({ to: "/settings", search: { section: FORGE_SETTINGS_ANCHOR } })
          }
        >
          {t("workspace.git.featurePrView.connectAProvider", "Connect a provider")}
        </Button>
      }
    />
  );
}
