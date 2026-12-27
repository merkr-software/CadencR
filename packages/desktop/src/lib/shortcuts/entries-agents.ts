import type { Shortcut } from "./types";
import { PLATFORM_IS_MAC } from "./format";

/** The Agents page (`/agents`): the panes, not what is inside one. */
export const AGENTS_SHORTCUTS = [
  {
    id: "agents-search",
    keys: ["mod", "shift", "f"],
    describe(t) {
      return t("shortcuts.descriptions.agents-search", "Focus agents search");
    },
    scope: "unified-agents",
  },
  {
    id: "agents-pin",
    keys: ["mod", "shift", "p"],
    describe(t) {
      return t("shortcuts.descriptions.agents-pin", "Pin / unpin active agent");
    },
    scope: "unified-agents",
  },
  {
    id: "agents-hide",
    keys: ["mod", "shift", "h"],
    describe(t) {
      return t("shortcuts.descriptions.agents-hide", "Hide active agent from this view");
    },
    scope: "unified-agents",
  },
  {
    id: "agents-navigate-left",
    keys: ["mod", "alt", "left"],
    describe(t) {
      return t("shortcuts.descriptions.agents-navigate-left", "Move selection left");
    },
    scope: "unified-agents",
  },
  {
    id: "agents-navigate-right",
    keys: ["mod", "alt", "right"],
    describe(t) {
      return t("shortcuts.descriptions.agents-navigate-right", "Move selection right");
    },
    scope: "unified-agents",
  },
  {
    id: "agents-navigate-up",
    keys: ["mod", "alt", "up"],
    describe(t) {
      return t("shortcuts.descriptions.agents-navigate-up", "Move selection up");
    },
    scope: "unified-agents",
  },
  {
    id: "agents-navigate-down",
    keys: ["mod", "alt", "down"],
    describe(t) {
      return t("shortcuts.descriptions.agents-navigate-down", "Move selection down");
    },
    scope: "unified-agents",
  },
  {
    id: "agents-open-feature",
    keys: ["mod", "shift", "o"],
    describe(t) {
      return t("shortcuts.descriptions.agents-open-feature", "Open active agent's feature page");
    },
    scope: "unified-agents",
  },
  {
    id: "agents-add",
    keys: ["mod", "shift", "n"],
    describe(t) {
      return t("shortcuts.descriptions.agents-add", "Add an agent to the screen");
    },
    scope: "unified-agents",
  },
  {
    id: "agents-next-calling",
    keys: ["mod", "alt", "n"],
    describe(t) {
      return t(
        "shortcuts.descriptions.agents-next-calling",
        "Go to the next agent waiting for you",
      );
    },
    scope: "unified-agents",
  },
  {
    id: "agents-enlarge",
    keys: ["mod", "alt", "z"],
    describe(t) {
      return t("shortcuts.descriptions.agents-enlarge", "Enlarge the active agent, or put it back");
    },
    scope: "unified-agents",
  },
  {
    // The second one is the chord that opens the page: pressed again, it refreshes it.
    id: "agents-tidy",
    keys: ["mod", "r"],
    altKeys: ["mod", "shift", "r"],
    describe(t) {
      return t(
        "shortcuts.descriptions.agents-refresh",
        "Refresh the grid and tidy up the finished agents",
      );
    },
    scope: "unified-agents",
    aliases: ["tidy", "update", "reload"],
  },
  {
    id: "agents-compose",
    keys: ["mod", "alt", "c"],
    describe(t) {
      return t("shortcuts.descriptions.agents-compose", "Choose who is in the grid");
    },
    scope: "unified-agents",
    aliases: ["compose", "edit"],
  },
  {
    // Ctrl+Alt+T opens the system's terminal on most Linux desktops.
    id: "agents-new-grid",
    keys: PLATFORM_IS_MAC ? ["mod", "alt", "t"] : ["mod", "alt", "shift", "t"],
    describe(t) {
      return t("shortcuts.descriptions.agents-new-grid", "Start a new grid");
    },
    scope: "unified-agents",
  },
  {
    id: "agents-grid-1-9",
    keys: ["mod", "alt", "1-9"],
    describe(t) {
      return t("shortcuts.descriptions.agents-grid-1-9", "Go to grid 1–9");
    },
    scope: "unified-agents",
  },
  {
    id: "agents-layout",
    keys: ["mod", "alt", "s"],
    describe(t) {
      return t("shortcuts.descriptions.agents-layout", "Switch the layout of the agents");
    },
    scope: "unified-agents",
  },
  {
    id: "agents-move-left",
    keys: ["mod", "alt", "shift", "left"],
    describe(t) {
      return t("shortcuts.descriptions.agents-move-left", "Move the active agent left");
    },
    scope: "unified-agents",
  },
  {
    id: "agents-move-right",
    keys: ["mod", "alt", "shift", "right"],
    describe(t) {
      return t("shortcuts.descriptions.agents-move-right", "Move the active agent right");
    },
    scope: "unified-agents",
  },
  {
    id: "agents-move-up",
    keys: ["mod", "alt", "shift", "up"],
    describe(t) {
      return t("shortcuts.descriptions.agents-move-up", "Move the active agent up");
    },
    scope: "unified-agents",
  },
  {
    id: "agents-move-down",
    keys: ["mod", "alt", "shift", "down"],
    describe(t) {
      return t("shortcuts.descriptions.agents-move-down", "Move the active agent down");
    },
    scope: "unified-agents",
  },
] as const satisfies readonly Shortcut[];
