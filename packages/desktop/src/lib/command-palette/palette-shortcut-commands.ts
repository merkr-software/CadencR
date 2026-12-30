import { localizedSearchKeywords } from "@/lib/i18n/search-keywords";
import type { ShortcutId } from "@/lib/shortcuts/registry";

/**
 * Shortcuts the palette offers as commands, with the palette's own wording.
 * Only these register their handler (see `useShortcutPaletteAction`); the rest
 * (navigation inside a list, vim chords, answers to a prompt) make no sense
 * out of context. Titles end with "…" when they open something to fill in.
 */

export type PaletteCommandGroup =
  | "Navigate"
  | "Create"
  | "Conversation"
  | "Git"
  | "Agent"
  | "View"
  | "Settings";

type LabelTranslator = (key: string, defaultValue: string) => string;

interface PaletteShortcutMeta {
  title: (t: LabelTranslator) => string;
  group: PaletteCommandGroup;
  keywords: (t: LabelTranslator) => readonly string[];
}

export const PALETTE_SHORTCUT_COMMANDS = {
  "navigate-back": {
    title: (t) => t("palette.shortcuts.navigate-back", "Go back"),
    group: "Navigate",
    keywords: (t) =>
      localizedSearchKeywords(t, "palette.shortcutKeywords.navigate-back", "history, previous"),
  },
  "navigate-forward": {
    title: (t) => t("palette.shortcuts.navigate-forward", "Go forward"),
    group: "Navigate",
    keywords: (t) =>
      localizedSearchKeywords(t, "palette.shortcutKeywords.navigate-forward", "history, next"),
  },
  "sidebar-workspace-previous": {
    title: (t) => t("shortcuts.descriptions.sidebar-workspace-previous", "Previous workspace"),
    group: "Navigate",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.sidebar-workspace-switch",
        "switch workspace, zen",
      ),
  },
  "sidebar-workspace-next": {
    title: (t) => t("shortcuts.descriptions.sidebar-workspace-next", "Next workspace"),
    group: "Navigate",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.sidebar-workspace-switch",
        "switch workspace, zen",
      ),
  },
  "toggle-sidebar": {
    title: (t) => t("palette.shortcuts.toggle-sidebar", "Toggle sidebar"),
    group: "View",
    keywords: (t) =>
      localizedSearchKeywords(t, "palette.shortcutKeywords.toggle-sidebar", "hide, show, panel"),
  },
  "layout-fullscreen": {
    title: (t) => t("palette.shortcuts.layout-fullscreen", "Toggle fullscreen"),
    group: "View",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.layout-fullscreen",
        "zen, focus, maximize, zoom, distraction",
      ),
  },
  "zoom-in": {
    title: (t) => t("palette.shortcuts.zoom-in", "Zoom in"),
    group: "View",
    keywords: (t) =>
      localizedSearchKeywords(t, "palette.shortcutKeywords.zoom-in", "bigger, font, scale"),
  },
  "zoom-out": {
    title: (t) => t("palette.shortcuts.zoom-out", "Zoom out"),
    group: "View",
    keywords: (t) =>
      localizedSearchKeywords(t, "palette.shortcutKeywords.zoom-out", "smaller, font, scale"),
  },
  "zoom-reset": {
    title: (t) => t("palette.shortcuts.zoom-reset", "Reset zoom"),
    group: "View",
    keywords: (t) =>
      localizedSearchKeywords(t, "palette.shortcutKeywords.zoom-reset", "actual size, 100%"),
  },
  "shortcuts-help": {
    title: (t) => t("palette.shortcuts.shortcuts-help", "Keyboard shortcuts"),
    group: "View",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.shortcuts-help",
        "help, cheatsheet, keys, hotkeys",
      ),
  },
  "stop-all-agents": {
    title: (t) => t("palette.shortcuts.stop-all-agents", "Stop all running agents"),
    group: "Agent",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.stop-all-agents",
        "interrupt, cancel, halt, kill",
      ),
  },
  "delete-feature": {
    title: (t) => t("palette.shortcuts.delete-feature", "Archive conversation…"),
    group: "Conversation",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.delete-feature",
        "delete, remove, close, done",
      ),
  },
  "edit-label": {
    title: (t) => t("palette.shortcuts.edit-label", "Edit label…"),
    group: "Conversation",
    keywords: (t) =>
      localizedSearchKeywords(t, "palette.shortcutKeywords.edit-label", "tag, status"),
  },
  "feature-settings": {
    title: (t) => t("palette.shortcuts.feature-settings", "Conversation settings…"),
    group: "Conversation",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.feature-settings",
        "worktree, branch, preferences",
      ),
  },
  "for-me-done": {
    title: (t) => t("palette.shortcuts.for-me-done", "Mark as done"),
    group: "Conversation",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.for-me-done",
        "for me, handled, dismiss, review",
      ),
  },
  "content-search": {
    title: (t) => t("palette.shortcuts.content-search", "Search in files…"),
    group: "Conversation",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.content-search",
        "grep, find, content, text, ripgrep",
      ),
  },
  "pane-agent": {
    title: (t) => t("palette.shortcuts.pane-agent", "Show Agent tab"),
    group: "Conversation",
    keywords: (t) =>
      localizedSearchKeywords(t, "palette.shortcutKeywords.pane-agent", "chat, pane"),
  },
  "pane-terminal": {
    title: (t) => t("palette.shortcuts.pane-terminal", "Show Terminal tab"),
    group: "Conversation",
    keywords: (t) =>
      localizedSearchKeywords(t, "palette.shortcutKeywords.pane-terminal", "shell, pane"),
  },
  "pane-git": {
    title: (t) => t("palette.shortcuts.pane-git", "Show Git tab"),
    group: "Conversation",
    keywords: (t) =>
      localizedSearchKeywords(t, "palette.shortcutKeywords.pane-git", "diff, changes, pane"),
  },
  "pane-editor": {
    title: (t) => t("palette.shortcuts.pane-editor", "Show Editor tab"),
    group: "Conversation",
    keywords: (t) =>
      localizedSearchKeywords(t, "palette.shortcutKeywords.pane-editor", "code, files, pane"),
  },
  "pane-browser": {
    title: (t) => t("palette.shortcuts.pane-browser", "Show Browser tab"),
    group: "Conversation",
    keywords: (t) =>
      localizedSearchKeywords(t, "palette.shortcutKeywords.pane-browser", "web, preview, pane"),
  },
  "layout-auto-toggle": {
    title: (t) => t("palette.shortcuts.layout-auto-toggle", "Toggle auto layout"),
    group: "View",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.layout-auto-toggle",
        "split, panes, reveal",
      ),
  },
  "conversation-search": {
    title: (t) => t("palette.shortcuts.conversation-search", "Find in conversation…"),
    group: "Conversation",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.conversation-search",
        "search, transcript, messages",
      ),
  },
  "git-actions": {
    title: (t) => t("palette.shortcuts.git-actions", "Git actions…"),
    group: "Git",
    keywords: (t) =>
      localizedSearchKeywords(t, "palette.shortcutKeywords.git-actions", "git, menu"),
  },
  "custom-actions": {
    title: (t) => t("palette.shortcuts.custom-actions", "Custom actions…"),
    group: "Conversation",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.custom-actions",
        "run, task, script, command, runs",
      ),
  },
  "git-commit": {
    title: (t) => t("palette.shortcuts.git-commit", "Commit…"),
    group: "Git",
    keywords: (t) =>
      localizedSearchKeywords(t, "palette.shortcutKeywords.git-commit", "git, save, stage"),
  },
  "git-push": {
    title: (t) => t("palette.shortcuts.git-push", "Push…"),
    group: "Git",
    keywords: (t) =>
      localizedSearchKeywords(t, "palette.shortcutKeywords.git-push", "git, upload, remote"),
  },
  "git-pr": {
    title: (t) => t("palette.shortcuts.git-pr", "Create pull request…"),
    group: "Git",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.git-pr",
        "git, pr, compare, merge request, review",
      ),
  },
  "agent-model-picker": {
    title: (t) => t("palette.shortcuts.agent-model-picker", "Change model…"),
    group: "Agent",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.agent-model-picker",
        "provider, claude, codex, llm",
      ),
  },
  "agent-permission-mode": {
    title: (t) => t("palette.shortcuts.agent-permission-mode", "Cycle permission mode"),
    group: "Agent",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.agent-permission-mode",
        "plan, auto, accept edits, bypass",
      ),
  },
  "agents-add": {
    title: (t) => t("palette.shortcuts.agents-add", "Add an agent to the screen…"),
    group: "View",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.agents-add",
        "new, start, create, bring, show, pane",
      ),
  },
  "agents-next-calling": {
    title: (t) => t("palette.shortcuts.agents-next-calling", "Next agent waiting for you"),
    group: "View",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.agents-next-calling",
        "question, approval, failed, attention, jump",
      ),
  },
  "agents-enlarge": {
    title: (t) => t("palette.shortcuts.agents-enlarge", "Enlarge the active agent"),
    group: "View",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.agents-enlarge",
        "fullscreen, maximize, zoom, focus, big",
      ),
  },
  "agents-tidy": {
    title: (t) =>
      t("palette.shortcuts.agents-refresh", "Refresh the grid and tidy up finished agents"),
    group: "View",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.agents-refresh",
        "reload, update, clean, clear, remove, done, hide",
      ),
  },
  "agents-compose": {
    title: (t) => t("palette.shortcuts.agents-compose", "Choose the agents of the grid…"),
    group: "View",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.agents-compose",
        "compose, edit, follow, add, remove, grid, selection",
      ),
  },
  "agents-new-grid": {
    title: (t) => t("palette.shortcuts.agents-new-grid", "New grid of agents"),
    group: "View",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.agents-new-grid",
        "tab, create, compose, mission, project",
      ),
  },
  "agents-layout": {
    title: (t) => t("palette.shortcuts.agents-layout", "Switch the agents layout"),
    group: "View",
    keywords: (t) =>
      localizedSearchKeywords(
        t,
        "palette.shortcutKeywords.agents-layout",
        "grid, columns, large, split, arrange",
      ),
  },
} satisfies Partial<Record<ShortcutId, PaletteShortcutMeta>>;

export type PaletteShortcutId = keyof typeof PALETTE_SHORTCUT_COMMANDS;

export function isPaletteShortcut(id: ShortcutId): id is PaletteShortcutId {
  return Object.hasOwn(PALETTE_SHORTCUT_COMMANDS, id);
}

export function paletteCommandGroupLabel(group: PaletteCommandGroup, t: LabelTranslator): string {
  switch (group) {
    case "Navigate":
      return t("palette.groups.navigate", "Navigate");
    case "Create":
      return t("palette.groups.create", "Create");
    case "Conversation":
      return t("palette.groups.conversation", "Conversation");
    case "Git":
      return t("palette.groups.git", "Git");
    case "Agent":
      return t("palette.groups.agent", "Agent");
    case "View":
      return t("palette.groups.view", "View");
    case "Settings":
      return t("palette.groups.settings", "Settings");
  }
}
