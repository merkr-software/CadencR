import { translateUi, type UiTranslator } from "@/lib/i18n/ui";
import type { CleanupReport, StepOutcome } from "@/api/generated";

/**
 * The service's `blocked_reason` when the project's destroy commands failed
 * and the worktree was kept. Removing it anyway takes the user's explicit
 * consent (`skip_destroy_commands`), apart from the consent to lose changes.
 */
export const DESTROY_SCRIPT_FAILED = "destroy_script_failed";

/** The service's `blocked_reason` for a worktree with uncommitted or
 * untracked changes: removing it anyway takes the consent to lose them. */
export const DIRTY_WORKTREE = "dirty_worktree";

/** The service's `blocked_reason` for a worktree the user made outside
 * Cadencr: removing it takes their consent, like losing its changes. */
export const EXTERNAL_WORKTREE = "external_worktree";

/** The service's steps: a new one must get a label here before this builds. */
export type CleanupStepName = keyof CleanupReport;

/** The service's run order: the project's destroy commands, when it has any,
 * run inside the worktree just before it is removed. */
const CLEANUP_STEPS: readonly CleanupStepName[] = [
  "terminals",
  "browser_tabs",
  "destroy_commands",
  "worktree",
  "branch",
];

const CLEANUP_STEP_LABELS: Record<CleanupStepName, (t: UiTranslator) => string> = {
  terminals: (t) => t("conversation.archive-cleanup-report.terminals", "Terminals"),
  browser_tabs: (t) => t("conversation.archive-cleanup-report.browserTabs", "Browser tabs"),
  destroy_commands: (t) =>
    t("conversation.archive-cleanup-report.destroyCommands", "Destroy commands"),
  worktree: (t) => t("conversation.archive-cleanup-report.worktree", "Worktree"),
  branch: (t) => t("conversation.archive-cleanup-report.branch", "Branch"),
};

export interface ReportedStep {
  name: CleanupStepName;
  step: StepOutcome;
}

/** The requested steps, in run order. */
export function reportedSteps(report: CleanupReport): ReportedStep[] {
  return CLEANUP_STEPS.flatMap((name) => {
    const step = report[name];
    return step ? [{ name, step }] : [];
  });
}

/** Steps only the user can move forward: resume them, or confirm forcing them. */
export function stepsNeedingAttention(report: CleanupReport): ReportedStep[] {
  return reportedSteps(report).filter(({ step }) =>
    ["interrupted", "failed", "blocked"].includes(step.status),
  );
}

export function isSettledReport(report: CleanupReport): boolean {
  return reportedSteps(report).every(
    ({ step }) => step.status === "done" || step.status === "skipped",
  );
}

/** What the user reads for a step: its outcome, then why. `headline` keeps
 * the first line of why: the destroy commands' output follows it, and a toast
 * has no room for it (the cleanup dialog shows it). */
export function describeStep(
  { step }: ReportedStep,
  t: UiTranslator = translateUi,
  { headline = false }: { headline?: boolean } = {},
): string {
  const detail = step.message ?? step.reason ?? step.detail;
  const why = headline ? detail?.split("\n", 1)[0] : detail;
  const status = cleanupStatusLabel(step.status, t);
  return why
    ? t("conversation.archive-cleanup-report.statusWithDetail", "{{status}}: {{detail}}", {
        status,
        detail: why,
      })
    : status;
}

const STATUS_LABELS: Record<StepOutcome["status"], (t: UiTranslator) => string> = {
  pending: (t) => t("conversation.archive-cleanup-report.pending", "Pending"),
  running: (t) => t("conversation.archive-cleanup-report.inProgress", "In progress"),
  interrupted: (t) => t("conversation.archive-cleanup-report.interrupted", "Interrupted"),
  done: (t) => t("conversation.archive-cleanup-report.done", "Done"),
  skipped: (t) => t("conversation.archive-cleanup-report.skipped", "Skipped"),
  blocked: (t) => t("conversation.archive-cleanup-report.blocked", "Blocked"),
  failed: (t) => t("conversation.archive-cleanup-report.failed", "Failed"),
};

export function cleanupStepLabel(name: CleanupStepName, t: UiTranslator = translateUi): string {
  return CLEANUP_STEP_LABELS[name](t);
}

export function cleanupStatusLabel(
  status: StepOutcome["status"],
  t: UiTranslator = translateUi,
): string {
  return STATUS_LABELS[status](t);
}

/** One line per step for a toast description: why each stopped, in brief. */
export function reportDescription(steps: readonly ReportedStep[]): string {
  return steps
    .map((entry) =>
      translateUi("conversation.archive-cleanup-report.stepWithStatus", "{{step}}: {{status}}", {
        step: cleanupStepLabel(entry.name),
        status: describeStep(entry, translateUi, { headline: true }),
      }),
    )
    .join("\n");
}

/** The steps that did something, for a success toast. */
export function doneSummary(report: CleanupReport): string | undefined {
  const done = reportedSteps(report).filter(({ step }) => step.status === "done");
  if (done.length === 0) return undefined;
  const steps = done.map(({ name }) => cleanupStepLabel(name).toLowerCase());
  return translateUi(
    "conversation.archiveCleanupReport.cleanupFinished",
    "Cleanup finished: {{steps}}.",
    { steps: steps.join(", ") },
  );
}
