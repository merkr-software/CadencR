// @vitest-environment happy-dom
import type { HotkeyPlatform } from "@tanstack/hotkeys";
import { describe, expect, it, vi } from "vitest";

import { compileHotkeyMatcher } from "./match";
import { SHORTCUTS, type ShortcutScopeId } from "./registry";
import { resolveHotkeyTrigger } from "./resolve";

const shortcutPlatform = vi.hoisted(() => ({ isMac: true }));
vi.mock("./format", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./format")>()),
  get PLATFORM_IS_MAC() {
    return shortcutPlatform.isMac;
  },
}));

function shortcutKeys(id: string): string[] {
  const shortcut = SHORTCUTS.find((entry) => entry.id === id);
  if (!shortcut) throw new Error(`Shortcut not found: ${id}`);
  return shortcut.keys;
}

const NAMED_KEYS: Readonly<Record<string, { key: string; code: string }>> = {
  backspace: { key: "Backspace", code: "Backspace" },
  f2: { key: "F2", code: "F2" },
  left: { key: "ArrowLeft", code: "ArrowLeft" },
  right: { key: "ArrowRight", code: "ArrowRight" },
  up: { key: "ArrowUp", code: "ArrowUp" },
  down: { key: "ArrowDown", code: "ArrowDown" },
  PageUp: { key: "PageUp", code: "PageUp" },
  PageDown: { key: "PageDown", code: "PageDown" },
};

/** The keydown a US keyboard sends for a registry chord of letters or named keys. */
function pressOf(keys: readonly string[], platform: HotkeyPlatform): KeyboardEvent {
  const last = keys.at(-1) ?? "";
  const shift = keys.includes("shift");
  const named = NAMED_KEYS[last];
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
 * The shortcuts in `scopes` that fire on a press of `id`'s chord, on macOS
 * and Linux, matched the way the app matches keys: modifier order, Shift
 * aliasing and digit ranges all count, not only an identical spelling.
 */
function clashesWith(id: string, scopes: readonly ShortcutScopeId[]): string[] {
  const clashes = new Set<string>();
  for (const platform of ["mac", "linux"] as const) {
    const press = pressOf(shortcutKeys(id), platform);
    for (const shortcut of SHORTCUTS) {
      if (shortcut.id === id || !scopes.includes(shortcut.scope)) continue;
      if (compileHotkeyMatcher(resolveHotkeyTrigger(shortcut), platform)(press)) {
        clashes.add(shortcut.id);
      }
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

  it("scopes new-session to feature pages and gives the agents view its own mod+shift+n", () => {
    const newSession = SHORTCUTS.find((s) => s.id === "new-session");
    const agentsNew = SHORTCUTS.find((s) => s.id === "agents-new-feature");
    expect(newSession?.scope).toBe("feature");
    expect(newSession?.keys).toEqual(["mod", "shift", "n"]);
    expect(agentsNew?.scope).toBe("unified-agents");
    expect(agentsNew?.keys).toEqual(["mod", "shift", "n"]);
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

describe("sidebar reorder shortcuts", () => {
  it("add Shift to the focus moves and collide with no global or sidebar chord", () => {
    expect(shortcutKeys("sidebar-reorder-up")).toEqual(["mod", "alt", "shift", "up"]);
    expect(shortcutKeys("sidebar-reorder-down")).toEqual(["mod", "alt", "shift", "down"]);
    for (const id of ["sidebar-reorder-up", "sidebar-reorder-down"]) {
      expect(clashesWith(id, ["global", "sidebar"])).toEqual([]);
    }
  });
});

describe("sidebar workspace shortcuts", () => {
  it.each(["mac", "linux"] as const)("uses free global shortcuts on %s", async (platform) => {
    shortcutPlatform.isMac = platform === "mac";
    vi.resetModules();
    try {
      const { SHORTCUTS: shortcuts } = await import("./registry");
      for (const [id, direction, pageKey] of [
        ["sidebar-workspace-previous", "left", "PageUp"],
        ["sidebar-workspace-next", "right", "PageDown"],
      ]) {
        const shortcut = shortcuts.find((entry) => entry.id === id);
        if (!shortcut) throw new Error(`Shortcut not found: ${id}`);
        expect(shortcut.scope).toBe("global");
        expect(shortcut.keys).toEqual(
          platform === "mac" ? ["mod", "alt", "shift", direction] : ["mod", pageKey],
        );
        const press = pressOf(shortcut.keys, platform);
        const matches = shortcuts.filter((entry) =>
          compileHotkeyMatcher(resolveHotkeyTrigger(entry), platform)(press),
        );
        expect(matches.map((entry) => entry.id)).toEqual([id]);
      }
    } finally {
      shortcutPlatform.isMac = true;
      vi.resetModules();
    }
  });
});
