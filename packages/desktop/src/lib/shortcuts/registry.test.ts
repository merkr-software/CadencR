// @vitest-environment happy-dom
import type { HotkeyPlatform } from "@tanstack/hotkeys";
import { describe, expect, it } from "vitest";

import { compileHotkeyMatcher } from "./match";
import { SHORTCUTS, type ShortcutScopeId } from "./registry";
import { resolveHotkeyTrigger } from "./resolve";
import type { Shortcut } from "./types";

function shortcutKeys(id: string): string[] {
  const shortcut = SHORTCUTS.find((entry) => entry.id === id);
  if (!shortcut) throw new Error(`Shortcut not found: ${id}`);
  return shortcut.keys;
}

function altShortcutKeys(id: string): string[] | undefined {
  const shortcut: Shortcut | undefined = SHORTCUTS.find((entry) => entry.id === id);
  return shortcut?.altKeys;
}

const NAMED_KEYS: Readonly<Record<string, { key: string; code: string }>> = {
  backspace: { key: "Backspace", code: "Backspace" },
  f2: { key: "F2", code: "F2" },
  up: { key: "ArrowUp", code: "ArrowUp" },
  down: { key: "ArrowDown", code: "ArrowDown" },
  left: { key: "ArrowLeft", code: "ArrowLeft" },
  right: { key: "ArrowRight", code: "ArrowRight" },
};

/** The keydown a US keyboard sends for a registry chord of letters, named keys or digits. */
function pressOf(keys: readonly string[], platform: HotkeyPlatform): KeyboardEvent {
  const last = keys.at(-1) ?? "";
  const shift = keys.includes("shift");
  const named = NAMED_KEYS[last] ?? (last === "1-9" ? { key: "1", code: "Digit1" } : undefined);
  const mod = keys.includes("mod");
  const event = new KeyboardEvent("keydown", {
    key: named?.key ?? (shift ? last.toUpperCase() : last),
    code: named?.code ?? `Key${last.toUpperCase()}`,
    metaKey: mod && platform === "mac",
    ctrlKey: (mod && platform !== "mac") || keys.includes("ctrl"),
    altKey: keys.includes("alt"),
    shiftKey: shift,
  });
  // happy-dom reports Ctrl+Alt as AltGraph, as Windows does; Chromium on
  // macOS and Linux does not.
  const modifierState = event.getModifierState.bind(event);
  Object.defineProperty(event, "getModifierState", {
    value: (name: string): boolean => name !== "AltGraph" && modifierState(name),
  });
  return event;
}

/**
 * The shortcuts in `scopes` that fire on a press of one of `id`'s chords, on macOS
 * and Linux, matched the way the app matches keys: modifier order, Shift
 * aliasing and digit ranges all count, not only an identical spelling.
 */
function clashesWith(id: string, scopes: readonly ShortcutScopeId[]): string[] {
  const clashes = new Set<string>();
  const chords = [shortcutKeys(id), altShortcutKeys(id)];
  for (const platform of ["mac", "linux"] as const) {
    const presses = chords.flatMap((keys) => (keys ? [pressOf(keys, platform)] : []));
    for (const shortcut of SHORTCUTS) {
      if (shortcut.id === id || !scopes.includes(shortcut.scope)) continue;
      const matches = compileHotkeyMatcher(resolveHotkeyTrigger(shortcut), platform);
      if (presses.some(matches)) clashes.add(shortcut.id);
    }
  }
  return [...clashes];
}

describe("shortcut registry", () => {
  it("keeps unified-agent open-feature on mod+shift+o so Git can use mod+o", () => {
    expect(shortcutKeys("agents-open-feature")).toEqual(["mod", "shift", "o"]);
    expect(shortcutKeys("git-open-in-editor")).toEqual(["mod", "o"]);
  });

  it("registers the approved bare-key Git navigation map", () => {
    expect({
      next: shortcutKeys("git-next-item"),
      previous: shortcutKeys("git-previous-item"),
      open: shortcutKeys("git-open-item"),
      back: shortcutKeys("git-back"),
      viewed: shortcutKeys("git-toggle-viewed"),
      picked: shortcutKeys("git-toggle-thread-picked"),
      stage: shortcutKeys("git-stage-file"),
      reset: shortcutKeys("git-reset-file"),
      down: shortcutKeys("git-scroll-down"),
      up: shortcutKeys("git-scroll-up"),
    }).toEqual({
      next: ["j"],
      previous: ["k"],
      open: ["l"],
      back: ["h"],
      viewed: ["v"],
      // `x` is the select-a-row key every forge inbox uses, and the one bare
      // letter this map had left.
      picked: ["x"],
      stage: ["s"],
      reset: ["r"],
      down: ["d"],
      up: ["u"],
    });
  });

  it("registers the approved persisted Git view map", () => {
    expect({
      uncommitted: shortcutKeys("git-show-uncommitted"),
      target: shortcutKeys("git-show-vs-target"),
      pullRequest: shortcutKeys("git-show-pull-request"),
      commits: shortcutKeys("git-show-commits"),
      branches: shortcutKeys("git-show-branches"),
      stashes: shortcutKeys("git-show-stashes"),
    }).toEqual({
      uncommitted: ["mod", "u"],
      target: ["mod", "t"],
      pullRequest: ["mod", "p"],
      commits: ["mod", "y"],
      branches: ["mod", "l"],
      stashes: ["mod", "s"],
    });
  });

  it("keeps local drafts and remote review feedback on explicit Git chords", () => {
    expect(shortcutKeys("diff-send-comments")).toEqual(["mod", "enter"]);
    expect(shortcutKeys("diff-send-review-comments")).toEqual(["mod", "shift", "enter"]);
    expect(shortcutKeys("git-next-review-thread")).toEqual(["mod", "shift", "j"]);
    expect(shortcutKeys("git-previous-review-thread")).toEqual(["mod", "shift", "k"]);
  });

  it("removes the superseded Ctrl-based diff shortcut identifiers", () => {
    const ids = new Set(SHORTCUTS.map((shortcut) => shortcut.id));
    expect(ids).not.toContain("diff-next-file");
    expect(ids).not.toContain("diff-prev-file");
    expect(ids).not.toContain("diff-toggle-file");
    expect(ids).not.toContain("diff-scroll-down");
    expect(ids).not.toContain("diff-scroll-up");
    expect(ids).not.toContain("diff-mark-viewed");
    expect(ids).not.toContain("diff-open-focused-file");
  });

  it("scopes new-session to feature pages and gives the Agents page its own mod+shift+n", () => {
    const newSession = SHORTCUTS.find((s) => s.id === "new-session");
    const agentsAdd = SHORTCUTS.find((s) => s.id === "agents-add");
    expect(newSession?.scope).toBe("feature");
    expect(newSession?.keys).toEqual(["mod", "shift", "n"]);
    expect(agentsAdd?.scope).toBe("unified-agents");
    expect(agentsAdd?.keys).toEqual(["mod", "shift", "n"]);
  });

  it("registers find-in-conversation on mod+f in the agent scope", () => {
    const conversationSearch = SHORTCUTS.find((s) => s.id === "conversation-search");
    expect(conversationSearch?.keys).toEqual(["mod", "f"]);
    expect(conversationSearch?.scope).toBe("agent");
    // mod+f is shared with the editor's "find in current file" — a deliberate
    // cross-scope reuse, gated by which tab is focused. They must NOT collide
    // within the same scope.
    const editorSearch = SHORTCUTS.find((s) => s.id === "editor-buffer-search");
    expect(editorSearch?.keys).toEqual(["mod", "f"]);
    expect(editorSearch?.scope).not.toBe(conversationSearch?.scope);
  });

  it("binds the attention jumps globally and the row actions to the sidebar", () => {
    expect(shortcutKeys("attention-next-needs-you")).toEqual(["mod", "j"]);
    expect(shortcutKeys("attention-next-unread")).toEqual(["mod", "alt", "j"]);
    const rowActions = SHORTCUTS.filter((shortcut) => shortcut.id.startsWith("sidebar-row-"));
    expect(rowActions.map((shortcut) => shortcut.id)).toEqual([
      "sidebar-row-pin",
      "sidebar-row-archive",
      "sidebar-row-rename",
      "sidebar-row-label",
      "sidebar-row-toggle-unread",
    ]);
    expect(rowActions.every((shortcut) => shortcut.scope === "sidebar")).toBe(true);
    // No global chord may collide with them: a global binding would fire too.
    for (const shortcut of rowActions) expect(clashesWith(shortcut.id, ["global"])).toEqual([]);
    // The check sees real overlaps: the terminal's ⌘⌫ is a row action's chord too.
    expect(clashesWith("terminal-delete-line", ["sidebar"])).toEqual(["sidebar-row-archive"]);
  });
});

describe("answer-newest-request shortcut", () => {
  it("is global on a free chord (⌘⇧A is the Agent tab's)", () => {
    expect(shortcutKeys("answer-newest-request")).toEqual(["mod", "alt", "a"]);
    const everyScope = [...new Set(SHORTCUTS.map((shortcut) => shortcut.scope))];
    expect(clashesWith("answer-newest-request", everyScope)).toEqual([]);
    expect(SHORTCUTS.find((s) => s.id === "answer-newest-request")?.scope).toBe("global");
  });
});

describe("browser-open-source shortcut", () => {
  it("is Git's open-in-editor chord, free in the Browser tab", () => {
    expect(shortcutKeys("browser-open-source")).toEqual(shortcutKeys("git-open-in-editor"));
    expect(clashesWith("browser-open-source", ["global", "sidebar", "browser"])).toEqual([]);
  });
});

describe("clear-toasts shortcut", () => {
  it("closes every toast from anywhere without firing anything else", () => {
    const everyScope = [...new Set(SHORTCUTS.map((shortcut) => shortcut.scope))];
    expect(clashesWith("clear-toasts", everyScope)).toEqual([]);
    // Ctrl+Alt+Backspace can end the session on Linux.
    expect(shortcutKeys("clear-toasts")).not.toContain("backspace");
  });
});

describe("goal shortcuts", () => {
  it("collide with nothing live at the same time in the agent tab", () => {
    expect(shortcutKeys("agent-goal-toggle")).toEqual(["mod", "alt", "g"]);
    expect(shortcutKeys("agent-goal-stop")).toEqual(["mod", "alt", "shift", "g"]);
    for (const id of ["agent-goal-toggle", "agent-goal-stop"]) {
      expect(clashesWith(id, ["global", "sidebar", "agent"])).toEqual([]);
    }
  });
});

describe("Agents page shortcuts", () => {
  const ids = SHORTCUTS.filter((shortcut) => shortcut.scope === "unified-agents").map(
    (shortcut) => shortcut.id,
  );
  // Each pane holds a whole conversation, whose own shortcuts stay live.
  const live: readonly ShortcutScopeId[] = [
    "global",
    "unified-agents",
    "feature-panes",
    "agent",
    "editor",
    "terminal",
    "sidebar",
    "feature",
    "browser",
    "editor-buffer",
  ];
  /** Chords the page takes over on purpose: it hears them first and stops them there. */
  const TAKEN_OVER: Readonly<Record<string, readonly string[]>> = {
    // Enlarging a pane is the page's full screen; the root handler stands down.
    "agents-enlarge": ["layout-fullscreen"],
    "agents-search": ["content-search"],
    "agents-add": ["new-session"],
    // Each pane's Home tab is a press on its strip away; hiding a pane has no other key.
    "agents-hide": ["pane-home"],
    // An editor keeps its symbol outline: the page leaves it the chord.
    "agents-open-feature": ["git-pr", "editor-symbol-outline"],
    // From one conversation to the next, even from a split terminal or an editor. While
    // the sidebar has the focus, it keeps up and down.
    "agents-navigate-left": ["terminal-nav-pane-left", "editor-nav-pane-left"],
    "agents-navigate-right": ["terminal-nav-pane-right", "editor-nav-pane-right"],
    "agents-navigate-up": [
      "sidebar-focus-up",
      "terminal-nav-pane-up",
      "editor-nav-pane-up",
      "editor-add-cursor-above",
    ],
    "agents-navigate-down": [
      "sidebar-focus-down",
      "terminal-nav-pane-down",
      "editor-nav-pane-down",
      "editor-add-cursor-below",
    ],
    // Opening the page again, from the page, brings it up to date. A browser tab
    // keeps its reload, and off macOS a message keeps its search in the history.
    "agents-tidy": ["open-unified-agents", "browser-reload", "prompt-history-search"],
    // A pane has no bar of custom actions.
    "agents-grid-1-9": ["custom-action-run-1-9"],
    "agents-move-up": ["sidebar-reorder-up"],
    "agents-move-down": ["sidebar-reorder-down"],
  };

  it("collide with nothing else live on the page", () => {
    const clashes = Object.fromEntries(
      ids.map((id) => [id, clashesWith(id, live)] as const).filter(([, found]) => found.length > 0),
    );
    expect(clashes).toEqual(TAKEN_OVER);
  });

  it("refresh the page with the browser's key, and with the one that opened it", () => {
    expect(shortcutKeys("agents-tidy")).toEqual(["mod", "r"]);
    expect(altShortcutKeys("agents-tidy")).toEqual(shortcutKeys("open-unified-agents"));
  });

  it("move a pane with the keys that move the focus, plus Shift", () => {
    for (const direction of ["left", "right", "up", "down"]) {
      expect(shortcutKeys(`agents-navigate-${direction}`)).toEqual(["mod", "alt", direction]);
      expect(shortcutKeys(`agents-move-${direction}`)).toEqual(["mod", "alt", "shift", direction]);
    }
  });

  it("fire on the physical key where Option types a symbol, whatever the layout", () => {
    // ⌥ on a Mac: the character is not the letter; on AZERTY, Z sits on another key.
    const cases = [
      { id: "agents-next-calling", key: "~", code: "KeyN" },
      { id: "agents-compose", key: "ç", code: "KeyC" },
      { id: "agents-new-grid", key: "†", code: "KeyT" },
      { id: "agents-grid-1-9", key: "¡", code: "Digit1" },
      { id: "agents-layout", key: "ß", code: "KeyS" },
    ];
    for (const { id, key, code } of cases) {
      const shortcut = SHORTCUTS.find((entry) => entry.id === id);
      if (!shortcut) throw new Error(`Shortcut not found: ${id}`);
      const press = new KeyboardEvent("keydown", { key, code, metaKey: true, altKey: true });
      expect(compileHotkeyMatcher(resolveHotkeyTrigger(shortcut), "mac")(press)).toBe(true);
    }
  });
});

describe("agent-launch-branch shortcut", () => {
  it("collides with nothing live at the same time in the agent tab", () => {
    expect(shortcutKeys("agent-launch-branch")).toEqual(["mod", "shift", "d"]);
    expect(
      clashesWith("agent-launch-branch", [
        "global",
        "sidebar",
        "unified-agents",
        "feature-panes",
        "feature",
        "agent",
      ]),
    ).toEqual([]);
  });
});

describe("agent-launch-project shortcut", () => {
  it("collides with nothing live at the same time in the agent tab", () => {
    expect(shortcutKeys("agent-launch-project")).toEqual(["mod", "alt", "o"]);
    expect(
      clashesWith("agent-launch-project", [
        "global",
        "sidebar",
        "unified-agents",
        "feature-panes",
        "feature",
        "agent",
      ]),
    ).toEqual([]);
  });

  it("fires on a layout where Option turns the letter into a symbol", () => {
    const shortcut = SHORTCUTS.find((entry) => entry.id === "agent-launch-project");
    if (!shortcut) throw new Error("Shortcut not found");
    const press = new KeyboardEvent("keydown", {
      key: "ø",
      code: "KeyO",
      metaKey: true,
      altKey: true,
    });
    expect(compileHotkeyMatcher(resolveHotkeyTrigger(shortcut), "mac")(press)).toBe(true);
  });
});

describe("sidebar reorder shortcuts", () => {
  it("add Shift to the focus moves and collide with no global or sidebar chord", () => {
    expect(shortcutKeys("sidebar-reorder-up")).toEqual(["mod", "alt", "shift", "up"]);
    expect(shortcutKeys("sidebar-reorder-down")).toEqual(["mod", "alt", "shift", "down"]);
    for (const id of ["sidebar-reorder-up", "sidebar-reorder-down"]) {
      expect(clashesWith(id, ["global", "sidebar"])).toEqual([]);
    }
  });
});
