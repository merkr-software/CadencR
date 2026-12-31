import { translateUi, useUiTranslation } from "@/lib/i18n/ui";
import type { ComponentProps } from "react";
import { GitPullRequestIcon } from "lucide-react";
import type { CiRollup, PrStatusSnapshot, PrSummary } from "@/api/generated";
import { otherOpenPrs, snapshotError, threadPrs, type ThreadPr } from "@/lib/thread-prs";
import { cn } from "@/lib/utils";

export type PrIndicatorTone = "blocked" | "danger" | "merged" | "neutral" | "ready" | "unresolved";

/**
 * Every tone resolves through a theme token. `ready` used to be a raw Tailwind
 * `blue-400`, which is the one hue in these maps that no theme gets to tune —
 * on the light grounds it lands around 2.3:1, well under the 4.5:1 these
 * 10.5px chips need. `--acc-cyan` is the same idea in a colour each theme
 * already picked for its own background (`#52bfd0` dark, `#007f9b` light).
 */

export const PR_ICON_STYLE: Record<PrIndicatorTone, string> = {
  blocked: "text-[var(--acc-orange)]",
  danger: "text-[var(--acc-red)]",
  merged: "text-[var(--acc-green)]",
  neutral: "text-muted-foreground",
  ready: "text-[var(--acc-cyan)]",
  unresolved: "text-[var(--acc-yellow)]",
};

/**
 * Amber and yellow as *text*, pulled a fifth of the way toward the foreground.
 * Raw, `--acc-orange` measured 4.49:1 on the light band at 11.5px — just under
 * the bar — and the yellow sits lower still; the mix clears it in light and
 * only brightens them in dark. Rings and icons keep the raw hue
 * (`PR_ICON_STYLE`): they are non-text and their bar is 3:1.
 */
export const TONE_TEXT: Record<PrIndicatorTone, string> = {
  ...PR_ICON_STYLE,
  blocked: "text-[color-mix(in_oklab,var(--acc-orange)_80%,var(--foreground))]",
  unresolved: "text-[color-mix(in_oklab,var(--acc-yellow)_80%,var(--foreground))]",
};

/**
 * Tone lives in the border and the glyph; the surface stays neutral.
 *
 * These used to carry a 10% wash of their own hue, which reads as a nice tint
 * and quietly costs the thing it sits behind: a wash pulls the background
 * *toward* the text colour, so the 10.5px number on it lost roughly a point of
 * contrast in every tone — `ready` measured 3.62 against a 4.5 bar on the light
 * grounds. `bg-background/50` is what `neutral` already used; the other five
 * now agree with it, and the coloured border still names the state.
 */
const PR_CHIP_SURFACE: Record<PrIndicatorTone, string> = {
  blocked: "border-[var(--acc-orange)]/40 bg-background/50",
  danger: "border-[var(--acc-red)]/40 bg-background/50",
  merged: "border-[var(--acc-green)]/40 bg-background/50",
  neutral: "border-border/70 bg-background/50",
  ready: "border-[var(--acc-cyan)]/40 bg-background/50",
  unresolved: "border-[var(--acc-yellow)]/40 bg-background/50",
};

/**
 * Fill classes for the solid dot that carries proposal health where there is no
 * room for words — the Git sub-tab strip. Same tones as the chip, as a fill
 * rather than a tint, because a 6px dot at 10% opacity reads as nothing.
 */
export const PR_TONE_DOT: Record<PrIndicatorTone, string> = {
  blocked: "bg-[var(--acc-orange)]",
  danger: "bg-[var(--acc-red)]",
  merged: "bg-[var(--acc-green)]",
  neutral: "bg-muted-foreground",
  ready: "bg-[var(--acc-cyan)]",
  unresolved: "bg-[var(--acc-yellow)]",
};

/**
 * What a tone reads: the current proposal's snapshot, or one entry of the
 * conversation's other proposals (`lib/thread-prs.ts`), which carry no error.
 */
export interface PrHealth {
  pr?: PrSummary | null;
  ci?: CiRollup | null;
  error?: string | null;
  /** The forge did not answer: `error` says why, and nothing about the proposal. */
  unreachable?: boolean;
  unresolved_threads?: number | null;
}

/** A health whose proposal is known — what there is something to say about. */
type KnownPrHealth = PrHealth & { pr: PrSummary };

export function prIndicatorTone(snapshot: PrHealth | undefined): PrIndicatorTone {
  const pr = snapshot?.pr;
  if (!pr) return "neutral";
  if (pr.state === "merged") return "merged";
  if (pr.state === "closed") return "neutral";
  // Red outranks orange: a failing check run is the one thing the user has to
  // act on, and "awaiting review" is the most common state to be in while it
  // fails. The sidebar has no second slot left to say it in.
  if (snapshotError(snapshot) || snapshot.ci?.state === "failing") {
    return "danger";
  }
  // A draft is still being written, so unanswered feedback on it is expected
  // rather than a call to action.
  if (pr.state === "draft") return "blocked";
  // Yellow is the "the machines are happy, the humans are not" state: green
  // checks used to read as ready-to-merge blue even with reviewers still
  // waiting on replies, which is the one case where the chip actively misled.
  // `unresolved_threads` is undefined when the poller never looked — unknown,
  // not zero — so an absent count correctly falls through to the checks.
  if (snapshot.ci?.state === "passing" && (snapshot.unresolved_threads ?? 0) > 0) {
    return "unresolved";
  }
  if (
    pr.review_state === "changes_requested" ||
    pr.review_state === "pending" ||
    snapshot.ci?.state === "running"
  ) {
    return "blocked";
  }
  return checksUnread(snapshot) ? "neutral" : "ready";
}

/** The forge never said how the checks went (a proposal without any says so): no verdict on them. */
function checksUnread(snapshot: PrHealth): boolean {
  return snapshot.unreachable === true && !snapshot.ci;
}

/** One thing said about a proposal, in its own tone: good news green, what blocks orange or red. */
export interface PrStatusFact {
  label: string;
  tone: PrIndicatorTone;
}

function prStateFact({ state }: PrSummary): PrStatusFact | null {
  switch (state) {
    case "merged":
      return { label: translateUi("sidebar.pr.merged", "merged"), tone: "merged" };
    case "draft":
      return { label: translateUi("sidebar.pr.draft", "draft"), tone: "neutral" };
    case "closed":
      return { label: translateUi("sidebar.pr.closed", "closed"), tone: "neutral" };
    default:
      return null;
  }
}

export function prReviewFact({ review_state }: PrSummary): PrStatusFact | null {
  switch (review_state) {
    case "approved":
      return { label: translateUi("sidebar.pr.approved", "approved"), tone: "merged" };
    case "changes_requested":
      return {
        label: translateUi("sidebar.pr.changesRequested", "changes requested"),
        tone: "blocked",
      };
    case "pending":
      return { label: translateUi("sidebar.pr.pendingReview", "review pending"), tone: "blocked" };
    default:
      return null;
  }
}

function prChecksFact(ci: CiRollup | null | undefined): PrStatusFact | null {
  switch (ci?.state) {
    case "passing":
      return { label: translateUi("sidebar.pr.checksPassing", "checks passing"), tone: "merged" };
    case "failing":
      return { label: translateUi("sidebar.pr.checksFailing", "checks failing"), tone: "danger" };
    case "running":
      return { label: translateUi("sidebar.pr.checksRunning", "checks running"), tone: "blocked" };
    default:
      return null;
  }
}

export function prThreadsFact(unresolved: number | null | undefined): PrStatusFact | null {
  if (!unresolved) return null;
  return {
    label: translateUi("sidebar.pr.unresolvedThreads", "{{count, number}} unresolved threads", {
      count: unresolved,
      defaultValue_one: "{{count, number}} unresolved thread",
    }),
    tone: "unresolved",
  };
}

/** What stands between a proposal and its merge, most decisive first. */
export function prStatusFacts(snapshot: KnownPrHealth): PrStatusFact[] {
  const { pr } = snapshot;
  const facts = [
    prStateFact(pr),
    prReviewFact(pr),
    prChecksFact(snapshot.ci),
    prThreadsFact(snapshot.unresolved_threads),
  ].filter((fact) => fact !== null);
  if (facts.length > 0) return facts;
  return [
    {
      label: translateUi("sidebar.pr.noBlockers", "no blockers reported"),
      tone: checksUnread(snapshot) ? "neutral" : "ready",
    },
  ];
}

export function prStatusLabel(snapshot: KnownPrHealth): string {
  const { pr } = snapshot;
  return translateUi("sidebar.pr.statusLabel", "{{kind}} #{{number}} · {{details}}", {
    kind: pr.pr_label,
    number: pr.number,
    details: prStatusFacts(snapshot)
      .map((fact) => fact.label)
      .join(" · "),
  });
}

/** A proposal's health as a solid dot, where there is no room for words. */
export function PrToneDot({
  health,
  className,
  ...props
}: { health: PrHealth | undefined } & ComponentProps<"span">): React.JSX.Element {
  return (
    <span
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        PR_TONE_DOT[prIndicatorTone(health)],
        className,
      )}
      aria-hidden
      {...props}
    />
  );
}

/**
 * The sidebar row's forge slot. Normally the proposal chip; when a host lookup
 * failed before any proposal was found there is no chip to tint, so the error
 * still surfaces as a dot rather than disappearing.
 *
 * A forge that was never connected is not one of those failures and gets no dot:
 * on a fresh install every row would carry one, which is noise rather than news
 * — the same reason the poller stays quiet about a feature with no remote. The
 * PR pane is where that state is worth a word, and there it comes with a button.
 */
export function FeaturePrIndicator({
  snapshot,
  onOpen,
}: {
  snapshot: PrStatusSnapshot | undefined;
  /**
   * Show a proposal in the conversation's Git tab: `null` for the current
   * branch's, else another branch's number. The chip is a plain badge without it.
   */
  onOpen?: (prNumber: number | null) => void;
}): React.JSX.Element | null {
  // The current branch's proposal leads; a conversation whose current branch
  // has none still shows the one another of its branches has.
  const { t } = useUiTranslation();
  const prs = threadPrs(snapshot);
  const [primary] = prs;
  if (!primary) {
    const error = snapshotError(snapshot);
    if (!error || snapshot?.setup_required) return null;
    return (
      <span
        role="img"
        data-feature-pr
        className="size-1.5 shrink-0 rounded-full bg-[var(--acc-red)] ring-1 ring-background"
        aria-label={t("sidebar.pr.forgeStatusError", "Forge status error: {{error}}", { error })}
      />
    );
  }
  return <FeaturePrChip primary={primary} others={otherOpenPrs(prs, primary)} onOpen={onOpen} />;
}

/** Most to least in need of the user, for the "+N" of a conversation's other proposals. */
const TONE_URGENCY: readonly PrIndicatorTone[] = [
  "danger",
  "unresolved",
  "blocked",
  "ready",
  "merged",
  "neutral",
];

export function mostUrgentTone(entries: readonly ThreadPr[]): PrIndicatorTone {
  const tones = new Set(entries.map((entry) => prIndicatorTone(entry)));
  return TONE_URGENCY.find((tone) => tones.has(tone)) ?? "neutral";
}

function FeaturePrChip({
  primary,
  others,
  onOpen,
}: {
  primary: ThreadPr;
  /** The conversation's other open proposals. */
  others: readonly ThreadPr[];
  onOpen?: (prNumber: number | null) => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const entries = [primary, ...others];
  const label = entries
    .map((entry) =>
      entry.isCurrent
        ? prStatusLabel(entry)
        : t("sidebar.pr.branchStatusLabel", "{{branch}}: {{status}}", {
            branch: entry.branch,
            status: prStatusLabel(entry),
          }),
    )
    .join("; ");
  const tone = prIndicatorTone(primary);
  const running = primary.ci?.state === "running";
  const chip = (
    <span
      data-feature-pr
      className={cn(
        "inline-flex h-5 max-w-full shrink-0 items-center gap-1 rounded-md border px-1.5 font-mono text-[10.5px] font-medium leading-none tabular-nums",
        PR_CHIP_SURFACE[tone],
        PR_ICON_STYLE[tone],
        // A live check run is the one state worth a halo, and it breathes so
        // it reads as "still working". Settled verdicts stay flat.
        running && "pr-chip-checks-running",
      )}
      aria-label={onOpen ? undefined : label}
    >
      <GitPullRequestIcon className="size-3 shrink-0" aria-hidden />
      <span className="truncate">{primary.pr.number}</span>
      {others.length > 0 && (
        <span data-feature-pr-others className={PR_ICON_STYLE[mostUrgentTone(others)]}>
          +{others.length}
        </span>
      )}
    </span>
  );
  if (!onOpen) return chip;
  return (
    <button
      type="button"
      data-feature-pr-open
      aria-label={t(
        "sidebar.pr.openInGit",
        "Open {{kind}} #{{number}} in the Git tab. {{status}}",
        { kind: primary.pr.pr_label, number: primary.pr.number, status: label },
      )}
      className="inline-flex shrink-0 rounded-md outline-none focus-visible:ring-1 focus-visible:ring-ring"
      // The row navigates on pointer-down, before click would ever fire.
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onOpen(primary.isCurrent ? null : primary.pr.number);
      }}
    >
      {chip}
    </button>
  );
}
