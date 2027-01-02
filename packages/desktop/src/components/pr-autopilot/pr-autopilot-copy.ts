import type { PrAutopilot } from "@/api/generated";
import type { UiTranslator } from "@/lib/i18n/ui";

export interface PrAutopilotCopy {
  title: string;
  /** What it waits for, or why it stopped. */
  detail: string | null;
}

/**
 * Where a follow-up stands, when it is not something the pull request already
 * shows: checks that run, a draft, an approval or conflicts have their own
 * line, wherever the pull request is. `red`: its checks fail right now.
 */
export function prAutopilotCopy(
  autopilot: PrAutopilot,
  red: boolean,
  t: UiTranslator,
): PrAutopilotCopy | null {
  switch (autopilot.state) {
    case "fixing":
      return {
        title: t("prAutopilot.fixing", "The agent is fixing CI"),
        detail: waitsFor(autopilot, t),
      };
    case "waiting":
      return { title: willFix(t), detail: waitsFor(autopilot, t) };
    case "handed_over":
      return {
        // Checks run again on a commit pushed since: they are not red yet.
        title: red
          ? t("prAutopilot.handedOver", "Over to you: CI is still red")
          : t("prAutopilot.stoodDown", "The agent no longer fixes CI"),
        detail: whyItStopped(autopilot, t),
      };
    case "watching":
      return watchingCopy(autopilot, t);
    case "ready":
      return null;
  }
}

/** The same for the red checks themselves, which always have something to say. */
export function prRedChecksCopy(autopilot: PrAutopilot, t: UiTranslator): PrAutopilotCopy {
  return prAutopilotCopy(autopilot, true, t) ?? { title: willFix(t), detail: null };
}

function willFix(t: UiTranslator): string {
  return t("prAutopilot.willFix", "The agent will fix CI");
}

function watchingCopy({ reason, detail }: PrAutopilot, t: UiTranslator): PrAutopilotCopy | null {
  switch (reason) {
    case "checks_finishing":
      return {
        title: willFix(t),
        detail: t("prAutopilot.onceChecksFinish", "Once every check has finished"),
      };
    case "no_checks":
      return {
        title: t("prAutopilot.noChecks", "No check has run on this commit"),
        detail: t("prAutopilot.noChecksDetail", "No notification until one passes"),
      };
    case "forge_unavailable":
      return {
        title: t("prAutopilot.forgeUnavailable", "The forge doesn't answer, trying again"),
        detail: detail ?? null,
      };
    default:
      return null;
  }
}

/** What has to happen before the agent starts, or goes on. */
function waitsFor({ reason, branch }: PrAutopilot, t: UiTranslator): string | null {
  switch (reason) {
    case "agent_busy":
      return t("prAutopilot.agentBusy", "Once its current turn is over");
    case "agent_asks":
      return t("prAutopilot.agentAsks", "Once you have answered its request");
    case "queued_messages":
      return t("prAutopilot.queuedMessages", "Once your queued messages are sent");
    case "user_typing":
      return t("prAutopilot.userTyping", "Once you have stopped typing for a minute");
    case "other_branch":
      return t("prAutopilot.otherBranch", "Once `{{branch}}` is checked out here again", {
        branch,
      });
    case "unpushed_commits":
      return t("prAutopilot.unpushedCommits", "Once your commits are pushed");
    case "usage_limit":
      return t("prAutopilot.usageLimit", "Once your usage limit resets");
    default:
      return null;
  }
}

function whyItStopped(
  { reason, detail, max_attempts }: PrAutopilot,
  t: UiTranslator,
): string | null {
  switch (reason) {
    case "attempts_exhausted":
      return t("prAutopilot.attemptsExhausted", "The agent tried {{total, number}} times", {
        total: max_attempts,
      });
    case "no_push":
      return t("prAutopilot.noPush", "The agent pushed nothing: its reply says why");
    case "user_stopped":
      return t("prAutopilot.userStopped", "You stopped the agent");
    case "turn_failed":
      return withWords(t("prAutopilot.turnFailed", "The agent stopped on an error"), detail);
    case "launch_failed":
      return withWords(t("prAutopilot.launchFailed", "The agent could not start"), detail);
    default:
      return null;
  }
}

function withWords(sentence: string, words: string | null | undefined): string {
  return words ? `${sentence} · ${words}` : sentence;
}
