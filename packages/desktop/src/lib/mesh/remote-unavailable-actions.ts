import { translateUi } from "@/lib/i18n/ui";
import type { ShortcutId } from "@/lib/shortcuts/registry";

/**
 * Shortcuts that act on this machine (its panes, its checkout, its processes,
 * its database). On another machine's conversation they open nothing: a press
 * says why once, and the palette lists them greyed with the same reason.
 * Everything else (composer, gates, model and mode, conversation search,
 * navigation) works there as it does here.
 */
export const REMOTE_UNAVAILABLE_SHORTCUTS = [
  "pane-home",
  "pane-terminal",
  "pane-git",
  "pane-editor",
  "pane-browser",
  "layout-auto-toggle",
  "branch-menu",
  "git-actions",
  "git-commit",
  "git-push",
  "git-pr",
  "custom-actions",
  "custom-action-run-1-9",
  "content-search",
  "edit-label",
  "delete-feature",
] as const satisfies readonly ShortcutId[];

export type RemoteUnavailableShortcut = (typeof REMOTE_UNAVAILABLE_SHORTCUTS)[number];

const REMOTE_UNAVAILABLE_SET: ReadonlySet<ShortcutId> = new Set(REMOTE_UNAVAILABLE_SHORTCUTS);

export function isRemoteUnavailableShortcut(id: ShortcutId): id is RemoteUnavailableShortcut {
  return REMOTE_UNAVAILABLE_SET.has(id);
}

/** The action's name in the reason ("Terminal is available on …"). */
export function remoteUnavailableActionLabel(id: RemoteUnavailableShortcut): string {
  switch (id) {
    case "pane-home":
      return translateUi("conversation.webSocketSessionFeatureBlockTabs.homeTab", "Home");
    case "pane-terminal":
      return translateUi("conversation.webSocketSessionFeatureBlockTabs.terminalTab", "Terminal");
    case "pane-git":
      return translateUi("conversation.webSocketSessionFeatureBlockTabs.gitTab", "Git");
    case "pane-editor":
      return translateUi("conversation.webSocketSessionFeatureBlockTabs.editorTab", "Editor");
    case "pane-browser":
      return translateUi("conversation.webSocketSessionFeatureBlockTabs.browserTab", "Browser");
    case "layout-auto-toggle":
      return translateUi("workspace.tools.autoLayoutToggle.autoLayout", "Auto layout");
    case "branch-menu":
      return translateUi("workspace.git.branchMenu.manage", "Branch, target and worktree");
    case "git-actions":
      return translateUi("workspace.git.gitActionControls.gitActions", "Git actions");
    case "git-commit":
      return translateUi("workspace.git.useGitAction.commit", "Commit");
    case "git-push":
      return translateUi("workspace.git.useGitAction.push", "Push");
    case "git-pr":
      return translateUi("workspace.git.gitTabToggle.pullRequest", "Pull request");
    case "custom-actions":
    case "custom-action-run-1-9":
      return translateUi("customActions.customActionsLauncher.customActions", "Custom actions");
    case "content-search":
      return translateUi("search.content.title", "Search in files");
    case "edit-label":
      return translateUi("sidebar.projectFeatureRowParts.setLabel", "Set label");
    case "delete-feature":
      return translateUi("sidebar.row.archive", "Archive");
  }
}
