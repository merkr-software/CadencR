import type { UiTranslator } from "@/lib/i18n/ui";
import type { LaunchAgentStage, LaunchPlace, LaunchSetup } from "@/lib/launch/launch-plan";

export function placeLabel(place: LaunchPlace, t: UiTranslator): string {
  if (place.kind === "project") return t("conversation.launch.projectFolder", "Project folder");
  if (place.kind === "project_branch") {
    return place.ready
      ? t("conversation.launch.branchCreated", "Branch created")
      : t("conversation.launch.namingBranch", "Naming the branch");
  }
  if (place.error !== null) {
    return t("conversation.launch.worktreeNotCreated", "Worktree not created");
  }
  if (!place.ready) {
    return place.reused
      ? t("conversation.launch.openingWorktree", "Opening the worktree")
      : t("conversation.launch.creatingWorktree", "Creating the worktree");
  }
  // Without the branch it was forked from, the worktree may have been there before.
  return place.reused || place.base === null
    ? t("conversation.launch.worktreeReady", "Worktree ready")
    : t("conversation.launch.worktreeCreated", "Worktree created");
}

export function setupLabel(state: LaunchSetup["state"], t: UiTranslator): string {
  if (state === "done") return t("conversation.launch.setupComplete", "Setup complete");
  if (state === "error") return t("conversation.launch.setupFailed", "Setup failed");
  if (state === "pending") return t("conversation.launch.setup", "Setup");
  return t("conversation.launch.settingUp", "Setting up");
}

/** "2 of 3" while several commands run; nothing to count with one. */
export function setupProgress(setup: LaunchSetup, t: UiTranslator): string | null {
  const total = setup.commands.length;
  if (setup.state === "done" || setup.state === "pending" || total < 2) return null;
  return t("conversation.launch.setupProgress", "{{position}} of {{total}}", {
    position: setup.position,
    total,
  });
}

export function agentStageLabel(
  stage: LaunchAgentStage,
  place: LaunchPlace,
  t: UiTranslator,
): string {
  switch (stage) {
    case "waiting":
      return place.kind === "project_branch"
        ? t("conversation.launch.waitingForBranch", "Waiting for the branch")
        : t("conversation.launch.waitingForWorktree", "Waiting for the worktree");
    case "starting":
      return t("conversation.launch.starting", "Starting");
    case "reading":
      return t("conversation.launch.readingPrompt", "Reading your prompt");
    case "thinking":
      return t("conversation.launch.thinking", "Thinking");
  }
}
