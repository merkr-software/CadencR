import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { BotIcon, CircleCheckIcon, Loader2Icon } from "lucide-react";
import type { CiCheck, PrAutopilotState, PrMergeStatus, PrStatusSnapshot } from "@/api/generated";
import { prRedChecksCopy } from "@/components/pr-autopilot/pr-autopilot-copy";
import { PrAutopilotSwitch } from "@/components/pr-autopilot/PrAutopilotSwitch";
import { byUrgency, CiCheckRow } from "@/components/PrStatusBandChecks";
import { prStatusFacts, type PrIndicatorTone } from "@/components/PrStatusIndicators";
import { useAgentPathMapper } from "@/hooks/useGitPathPrefix";
import { usePrAutopilotControl } from "@/hooks/usePrAutopilotControl";
import { usePrMergeStatus } from "@/hooks/usePrMergeStatus";
import { usePrReviewThreads, type PrReviewThreads } from "@/hooks/usePrReviewThreads";
import { useSendUnresolvedPrComments } from "@/hooks/useSendUnresolvedPrComments";
import { isHeldMerge, isUserStep, prSteps, prStepTone, type PrStepKind } from "@/lib/home/pr-steps";
import { useUiTranslation } from "@/lib/i18n/ui";
import { agentOwnsRedChecks } from "@/lib/next-actions";
import { snapshotForPr, type ThreadPr } from "@/lib/thread-prs";
import { useHomeDetail } from "@/stores/home-details-store";
import { selectPrAutopilotOf, usePrAutopilotStore } from "@/stores/pr-autopilot-store";
import { prStepCopy, type PrStepSubject } from "./home-pr-copy";
import { HOME_META_CLASS } from "./home-row";
import { HomePrLaterStep, HomePrNextStep, HomePrStepIcon } from "./HomePrStep";
import { HomePrStepAction, type PrReviewHandoff } from "./HomePrStepAction";
import { HomePrThreads } from "./HomePrThreads";
import { HomeError, HomeMore, type HomeSectionProps } from "./HomeSection";

/** Checks not passed before the rest folds. */
const FOLDED_CHECKS = 3;

/** How long a step stays "sent" when the agent does not start on it. */
const HANDED_GRACE_MS = 10_000;

interface HomePrPlanProps extends HomeSectionProps {
  snapshot: PrStatusSnapshot;
  entry: ThreadPr;
  unpushed: number;
}

/**
 * What an open pull request still needs, the way it has to be dealt with: the
 * next step, with its button; the ones after it; then what is already fine.
 */
export function HomePrPlan({
  conversation,
  navigation,
  snapshot,
  entry,
  unpushed,
}: HomePrPlanProps): ReactElement | null {
  const { featureId, active, state } = conversation;
  const { t } = useUiTranslation();
  const shown = useMemo(() => snapshotForPr(snapshot, entry), [entry, snapshot]);
  const merge = usePrMergeStatus(shown, active);
  const follow = useFollowedChecks(featureId, entry);
  const steps = stepsLeft(prSteps(entry, { unpushed, merge: merge.status }), follow);
  const { reviews, handoff } = useReview(entry, featureId, {
    enabled: active && steps.includes("address_review"),
    onSend: navigation.askAgent,
  });
  const [handed, hand] = useHandedSteps(state === "working" || state === "waiting");
  const [next, ...later] = steps;
  if (!next) return null;
  const subject: PrStepSubject = { entry, unpushed, merge };
  const describe = (kind: PrStepKind, isNext: boolean) => ({
    ...prStepCopy(kind, subject, t, !isNext),
    // Held by the steps before it, the merge has no state of its own to show.
    ...prStepLook(kind, entry, !isNext && isHeldMerge(merge.status) ? undefined : merge.status),
    ...(kind === "fix_ci" ? follow.step : null),
    action:
      kind === "fix_ci" && follow.isAgents ? undefined : (
        <HomePrStepAction
          {...{ ...subject, kind, featureId, navigation, review: handoff, next: isNext }}
          resume={follow.resume}
          handed={handed.has(kind)}
          onHand={() => hand(kind)}
        />
      ),
  });
  return (
    <>
      <HomePrNextStep
        {...describe(next, true)}
        calm={
          handed.has(next) ||
          (next === "fix_ci" && follow.isAgents) ||
          !isUserStep(next, merge.status)
        }
      >
        <StepDetails {...{ kind: next, entry, featureId, reviews }} onOpen={navigation.openPr} />
      </HomePrNextStep>
      {later.length > 0 && (
        <ul data-home-pr-later>
          {later.map((kind) => (
            <HomePrLaterStep key={kind} {...describe(kind, false)} />
          ))}
        </ul>
      )}
      <Settled entry={entry} />
      <PrAutopilotSwitch
        featureId={featureId}
        entry={entry}
        told={steps.includes("fix_ci")}
        forgeErrorShown={Boolean(merge.errorMessage ?? snapshot.error)}
      />
      {/* A merge step says it itself, unless it shows what it last read. */}
      {merge.errorMessage && (merge.status || next !== "merge") && (
        <HomeError message={merge.errorMessage} onRetry={merge.refetch} />
      )}
    </>
  );
}

interface FollowedChecks {
  /** The agent repairs them on its own: nothing there for the user to do. */
  isAgents: boolean;
  /** Its words for the step, while it follows the pull request. */
  step: {
    title: string;
    detail?: string | null;
    icon?: ReactElement;
    tone?: PrIndicatorTone;
  } | null;
  resume: { onResume: () => void; disabled: boolean } | undefined;
}

/**
 * A forge may take the merge with red checks. Offering it would deny what the
 * agent is there for: it comes back once the checks are done.
 */
function stepsLeft(steps: PrStepKind[], { isAgents }: FollowedChecks): PrStepKind[] {
  const checksLeft = steps.includes("fix_ci") || steps.includes("checks");
  return isAgents && checksLeft ? steps.filter((kind) => kind !== "merge") : steps;
}

/** What the red checks ask of the user once an agent looks after the pull request. */
function useFollowedChecks(featureId: number, entry: ThreadPr): FollowedChecks {
  const { t } = useUiTranslation();
  const autopilot = usePrAutopilotStore(selectPrAutopilotOf(featureId, entry.pr.number));
  const control = usePrAutopilotControl(featureId, entry.pr.number, autopilot);
  if (!autopilot) return { isAgents: false, step: null, resume: undefined };
  const isAgents = agentOwnsRedChecks(autopilot);
  const { title, detail } = prRedChecksCopy(autopilot, t);
  return {
    isAgents,
    step: {
      title,
      // Without a word of its own, the step keeps the count of what failed.
      ...(detail ? { detail } : null),
      ...(isAgents ? { icon: <FollowIcon state={autopilot.state} />, tone: "ready" } : null),
    },
    resume:
      autopilot.state === "handed_over"
        ? { onResume: control.resume, disabled: control.isPending }
        : undefined,
  };
}

function FollowIcon({ state }: { state: PrAutopilotState }): ReactElement {
  return state === "fixing" ? (
    <Loader2Icon className="size-4 animate-spin" />
  ) : (
    <BotIcon className="size-4" />
  );
}

function prStepLook(
  kind: PrStepKind,
  entry: ThreadPr,
  merge: PrMergeStatus | undefined,
): { icon: ReactElement; tone: PrIndicatorTone } {
  return {
    icon: <HomePrStepIcon kind={kind} merge={merge} />,
    tone: prStepTone(kind, entry, merge),
  };
}

/** The review's threads, and the way they reach the agent. */
function useReview(
  { pr, isCurrent }: ThreadPr,
  featureId: number,
  { enabled, onSend }: { enabled: boolean; onSend: (message: string) => void },
): { reviews: PrReviewThreads; handoff: PrReviewHandoff } {
  const reviews = usePrReviewThreads(featureId, enabled, isCurrent ? undefined : pr.number);
  const toAgentPath = useAgentPathMapper(featureId, enabled);
  const { send, disabled } = useSendUnresolvedPrComments({
    unresolved: reviews.unresolved,
    pr,
    toAgentPath,
    onSend,
  });
  const isLoading = reviews.isLoading || (reviews.unresolvedCount > 0 && !toAgentPath);
  const handoff = useMemo<PrReviewHandoff>(
    () => ({ isLoading, send: disabled ? undefined : () => send() }),
    [disabled, isLoading, send],
  );
  return { reviews, handoff };
}

const NONE_HANDED: ReadonlySet<PrStepKind> = new Set();

/**
 * The steps given to the agent, until its turn ends: what they still ask for in
 * the meantime is no longer the user's to do. `inTurn` also while it waits for
 * an answer.
 */
function useHandedSteps(
  inTurn: boolean,
): readonly [ReadonlySet<PrStepKind>, (kind: PrStepKind) => void] {
  const [handed, setHanded] = useState(NONE_HANDED);
  const started = useRef(false);
  useEffect(() => {
    if (handed.size === 0) return;
    if (inTurn) {
      started.current = true;
      return;
    }
    const timer = setTimeout(() => setHanded(NONE_HANDED), started.current ? 0 : HANDED_GRACE_MS);
    return () => clearTimeout(timer);
  }, [handed, inTurn]);
  const hand = useCallback((kind: PrStepKind): void => {
    started.current = false;
    setHanded((steps) => new Set(steps).add(kind));
  }, []);
  return [handed, hand];
}

/** What the next step is about, by name: the checks that hold, or the reviewers' words. */
function StepDetails({
  kind,
  entry,
  featureId,
  reviews,
  onOpen,
}: {
  kind: PrStepKind;
  entry: ThreadPr;
  featureId: number;
  reviews: PrReviewThreads;
  onOpen: (prNumber: number | null) => void;
}): ReactElement | null {
  const { pr, ci, isCurrent } = entry;
  if (kind === "fix_ci" || kind === "checks") {
    const held = byUrgency(ci?.checks ?? []).filter(
      (check) => check.state === "failing" || check.state === "running",
    );
    return <HeldChecks featureId={featureId} prNumber={pr.number} held={held} />;
  }
  if (kind !== "address_review") return null;
  return (
    <HomePrThreads
      featureId={featureId}
      prNumber={pr.number}
      reviews={reviews}
      onOpen={() => onOpen(isCurrent ? null : pr.number)}
    />
  );
}

/** The checks that failed or still run, by name. */
function HeldChecks({
  featureId,
  prNumber,
  held,
}: {
  featureId: number;
  prNumber: number;
  held: readonly CiCheck[];
}): ReactElement | null {
  const [all, toggleAll] = useHomeDetail(featureId, `checks:${prNumber}`);
  if (held.length === 0) return null;
  return (
    <>
      <div className="-mr-2 ml-4 pt-1">
        {held.slice(0, all ? held.length : FOLDED_CHECKS).map((check) => (
          <CiCheckRow key={check.name} check={check} terse />
        ))}
      </div>
      <HomeMore open={all} hidden={held.length - FOLDED_CHECKS} onToggle={toggleAll} />
    </>
  );
}

/** What no longer stands in the way, in one line. */
function Settled({ entry }: { entry: ThreadPr }): ReactElement | null {
  const settled = prStatusFacts(entry).filter(({ tone }) => tone === "merged");
  if (settled.length === 0) return null;
  return (
    <p className="flex min-h-7 items-center gap-2">
      <CircleCheckIcon aria-hidden className="size-4 shrink-0 text-[var(--acc-green)]" />
      <span className={`${HOME_META_CLASS} min-w-0 truncate first-letter:uppercase`}>
        {settled.map(({ label }) => label).join(" · ")}
      </span>
    </p>
  );
}
