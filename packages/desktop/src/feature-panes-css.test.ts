// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * Stand-in for the Tailwind utilities and component rules whose cascade order
 * matters in `index.css` (`border-b`, `rounded*`, `command-palette.css`,
 * `phone-tab-bar.css`), so every override test actually beats a non-zero base.
 */
const BASE_RULES = `
  .border-b { border-bottom: 1px solid rgb(52, 55, 58); }
  .rounded { border-radius: 4px; }
  .rounded-xl { border-radius: calc(var(--radius) + 4px); }
  .rounded-\\[10px\\] { border-radius: 10px; }
  .rounded-\\[inherit\\] { border-radius: 12px; }
  .rounded-full { border-radius: 9999px; }
`;

const COMBINED_CSS = [
  BASE_RULES,
  ...[
    "theme.css",
    "theme-cadencr.css",
    "command-palette.css",
    "feature-panes.css",
    "theme-terminal.css",
    "phone-tab-bar.css",
  ].map((file) => readFileSync(join(process.cwd(), "src", file), "utf8")),
].join("\n");

/**
 * Split geometry. A floating card sits in a 6px frame, so two panes stand a
 * gutter + the resize handle + a gutter apart. The grid's outer edges have no
 * handle and no neighbour, so the shell gives its sides and bottom the handle
 * and the missing gutter, and a card along the top edge takes that gutter in
 * its own frame instead.
 *
 * `PaneChrome` decides which frame a pane draws: the root pane is the page's
 * ground unless the user draws it as a card (see `TabPane.test.tsx`). This file
 * pins what the stylesheet does with the markers.
 */
describe("feature panes CSS", () => {
  let sheet: HTMLStyleElement;
  let shell: HTMLDivElement;

  beforeAll(() => {
    sheet = document.createElement("style");
    sheet.textContent = COMBINED_CSS;
    document.head.append(sheet);
  });

  afterAll(() => {
    sheet.remove();
  });

  beforeEach(() => {
    shell = document.createElement("div");
    shell.dataset.featureLayoutShell = "";
    shell.dataset.hasFloatingPane = "true";
    document.body.append(shell);
  });

  afterEach(() => {
    shell.remove();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.tabs;
    delete document.documentElement.dataset.chassis;
  });

  function mountFrame(frame: "root" | "floating", gridTop: boolean): HTMLDivElement {
    const el = document.createElement("div");
    el.dataset.paneFrame = frame;
    if (gridTop) el.dataset.gridTop = "";
    shell.append(el);
    return el;
  }

  function mountRootStrip(gridTop = true): HTMLDivElement {
    const pane = document.createElement("div");
    pane.dataset.paneRoot = "";
    const strip = document.createElement("div");
    strip.dataset.paneTabStrip = "";
    pane.append(strip);
    mountFrame("root", gridTop).append(pane);
    return strip;
  }

  it("gives a segmented split one gutter, on the sides of a card that face the window", () => {
    document.documentElement.dataset.tabs = "segmented";
    shell.dataset.rootBesideCard = "";
    // The root pane's ground runs to the edges of the page.
    expect(getComputedStyle(shell).padding).toMatch(/^0(px)?$/);
    const ground = getComputedStyle(mountFrame("root", true));
    expect(ground.padding).toMatch(/^0(px)?$/);
    const card = mountFrame("floating", true);
    card.dataset.gridRight = "";
    card.dataset.gridBottom = "";
    const style = getComputedStyle(card);
    // Its tabs come first, on the line of the root pane's: no gutter above them.
    expect(style.paddingTop).toMatch(/^0(px)?$/);
    expect(style.paddingRight).toBe("calc(12px + 1px)");
    expect(style.paddingBottom).toBe("calc(12px + 1px)");
    expect(style.paddingLeft).toBe("");
    expect(getComputedStyle(mountRootStrip(true)).paddingTop).toBe("4px");
    expect(getComputedStyle(mountRootStrip(false)).paddingTop).toBe("calc(6px + 4px)");
  });

  it("folds a segmented pop pane to its header, without a card's gutter across the split", () => {
    document.documentElement.dataset.tabs = "segmented";
    const fold = (header: "bar" | "rail", rootGround: boolean): CSSStyleDeclaration => {
      const frame = mountFrame("floating", false);
      frame.dataset.gridRight = "";
      frame.dataset.gridBottom = "";
      frame.dataset.popHeader = header;
      if (rootGround) frame.dataset.rootGround = "true";
      return getComputedStyle(frame);
    };
    // Beside the root pane it is the root's ground, edge to edge.
    for (const header of ["bar", "rail"] as const) {
      expect(fold(header, true).padding, header).toMatch(/^0(px)?$/);
    }
    // Beside a card it keeps the card's sides, to line up with it.
    const bar = fold("bar", false);
    expect(bar.paddingBottom).toMatch(/^0(px)?$/);
    expect(bar.paddingRight).toBe("calc(12px + 1px)");
    const rail = fold("rail", false);
    expect(rail.paddingRight).toMatch(/^0(px)?$/);
    expect(rail.paddingBottom).toBe("calc(12px + 1px)");
  });

  it("marks the selected view with the primary only where the keyboard is", () => {
    const mark = (focused: boolean, idleSplit = false): string => {
      const pane = document.createElement("div");
      pane.dataset.paneId = "p";
      pane.dataset.paneFocused = String(focused);
      const split = document.createElement("div");
      if (idleSplit) split.dataset.editorSplitIdle = "";
      const row = document.createElement("div");
      row.dataset.viewTabs = "";
      split.append(row);
      pane.append(split);
      shell.append(pane);
      return getComputedStyle(row).getPropertyValue("--view-mark").trim();
    };
    document.documentElement.style.setProperty("--primary", "red");
    document.documentElement.style.setProperty("--muted-foreground", "gray");
    try {
      expect(mark(true)).toBe("red");
      expect(mark(false)).toBe("gray");
      expect(mark(true, true)).toBe("gray");
    } finally {
      document.documentElement.style.removeProperty("--primary");
      document.documentElement.style.removeProperty("--muted-foreground");
    }
  });

  it("keeps a block track behind the tabs of the root strip lowered beside a card", () => {
    const strip = mountRootStrip();
    document.documentElement.dataset.tabs = "block";
    shell.dataset.rootBesideCard = "";
    const style = getComputedStyle(strip);
    expect(style.paddingTop).not.toBe("");
    expect(style.backgroundClip).toBe("content-box");
    strip.dataset.dropOver = "";
    expect(getComputedStyle(strip).backgroundClip).toBe("content-box");
    // Any other padding would leave an unpainted gap beside or under the tabs.
    for (const side of ["paddingRight", "paddingBottom", "paddingLeft"] as const) {
      expect(["", "0px"], side).toContain(style[side]);
    }
  });

  it("lowers the root strip by the top gutter and border of the card in its row", () => {
    shell.dataset.rootBesideCard = "";
    const topRow = getComputedStyle(mountRootStrip(true)).paddingTop;
    const lowerRow = getComputedStyle(mountRootStrip(false)).paddingTop;
    expect(topRow).toBe("calc(12px + 2px)");
    expect(lowerRow).toBe("calc(6px + 1px)");
  });

  it("leaves strips without the drop and other tab styles painted to the border", () => {
    const strip = mountRootStrip();
    document.documentElement.dataset.tabs = "block";
    expect(getComputedStyle(strip).backgroundClip).not.toBe("content-box");
    document.documentElement.dataset.tabs = "segmented";
    shell.dataset.rootBesideCard = "";
    expect(getComputedStyle(strip).backgroundClip).not.toBe("content-box");
  });

  it("aligns the composer with the cards only while the root pane draws none", () => {
    const composerIn = (frame: "root" | "floating"): CSSStyleDeclaration => {
      const composer = document.createElement("div");
      composer.dataset.agentPromptBar = "";
      mountFrame(frame, false).append(composer);
      return getComputedStyle(composer);
    };
    expect(composerIn("root").paddingBottom).toBe("0px");
    expect(composerIn("floating").paddingBottom).toBe("");
  });

  it("gives the grid's outer edges the handle and the missing gutter", () => {
    expect(getComputedStyle(shell).padding).toBe("0px calc(6px + 1px) calc(6px + 1px)");
    delete shell.dataset.hasFloatingPane;
    expect(getComputedStyle(shell).padding).toBe("");
  });

  it("lifts every card on the grid's top edge, but not a root pane that draws none", () => {
    expect(getComputedStyle(mountFrame("floating", true)).paddingTop).toBe("calc(12px + 1px)");
    // Off the top edge a card keeps only its own `p-1.5` frame, which is a
    // utility class and therefore absent from this stylesheet.
    expect(getComputedStyle(mountFrame("floating", false)).paddingTop).toBe("");
    // The ground stays flush with the page header and bottoms out with the cards.
    const ground = getComputedStyle(mountFrame("root", true));
    expect(ground.paddingTop).toMatch(/^0(px)?$/);
    expect(ground.paddingBottom).toBe("6px");
  });

  it("drops the tab strip's bottom border only while a pop pane is folded", () => {
    const floatingPane = document.createElement("div");
    floatingPane.dataset.paneId = "pane-bottom";
    const strip = document.createElement("div");
    strip.dataset.paneTabStrip = "";
    strip.className = "border-b";
    floatingPane.append(strip);
    shell.append(floatingPane);

    expect(getComputedStyle(strip).borderBottomWidth).toBe("1px");
    floatingPane.dataset.popFolded = "true";
    expect(getComputedStyle(strip).borderBottomWidth).toBe("0px");
  });

  it("paints a folded side pop pane rail with the block tab track color only in block tabs", () => {
    document.documentElement.style.setProperty("--tab-track-bg", "rgb(9, 10, 12)");
    const makeRail = (dropOver?: string): HTMLDivElement => {
      const rail = document.createElement("div");
      rail.dataset.popPaneRail = "";
      if (dropOver !== undefined) rail.dataset.dropOver = dropOver;
      shell.append(rail);
      return rail;
    };
    try {
      document.documentElement.dataset.tabs = "segmented";
      expect(getComputedStyle(makeRail()).backgroundColor).not.toBe("rgb(9, 10, 12)");

      document.documentElement.dataset.tabs = "block";
      expect(getComputedStyle(makeRail()).backgroundColor).toBe("rgb(9, 10, 12)");
      expect(getComputedStyle(makeRail("true")).backgroundColor).not.toBe("rgb(9, 10, 12)");
    } finally {
      document.documentElement.style.removeProperty("--tab-track-bg");
    }
  });

  it("squares terminal chassis corners without breaking rounded-full, rounded-[inherit], or non-terminal themes", () => {
    document.documentElement.dataset.theme = "cadencr-terminal-dark";
    document.documentElement.dataset.chassis = "terminal";
    const rootStyle = getComputedStyle(document.documentElement);
    for (const token of [
      "--radius",
      "--radius-xs",
      "--radius-sm",
      "--radius-md",
      "--radius-2xl",
      "--radius-3xl",
      "--radius-4xl",
      "--radius-pill",
      "--composer-radius",
    ]) {
      expect(rootStyle.getPropertyValue(token).trim(), token).toBe("0px");
    }

    const cpDialog = document.createElement("div");
    cpDialog.dataset.slot = "dialog-content";
    cpDialog.className = "cp-dialog";

    const phoneBar = document.createElement("div");
    phoneBar.dataset.phoneTabBar = "";
    phoneBar.dataset.rail = "";
    const phoneTab = document.createElement("button");
    phoneTab.setAttribute("role", "tab");
    phoneBar.append(phoneTab);

    const probes = [
      Object.assign(document.createElement("div"), { className: "rounded" }),
      Object.assign(document.createElement("div"), { className: "rounded-xl" }),
      Object.assign(document.createElement("div"), { className: "rounded-[10px]" }),
      cpDialog,
      phoneTab,
    ];
    const dot = Object.assign(document.createElement("span"), { className: "rounded-full" });
    const inherited = Object.assign(document.createElement("div"), {
      className: "rounded-[inherit]",
    });
    shell.append(...probes.filter((el) => el !== phoneTab), phoneBar, dot, inherited);

    for (const el of probes) {
      expect(getComputedStyle(el).borderRadius, el.className || el.tagName).toBe("0px");
    }
    expect(getComputedStyle(dot).borderRadius).toBe("9999px");
    expect(getComputedStyle(inherited).borderRadius).toBe("12px");

    // Non-terminal themes keep their base radii untouched.
    document.documentElement.dataset.theme = "cadencr-dark";
    document.documentElement.dataset.chassis = "rail";
    const freshRounded = Object.assign(document.createElement("div"), { className: "rounded" });
    const freshTen = Object.assign(document.createElement("div"), { className: "rounded-[10px]" });
    shell.append(freshRounded, freshTen);
    expect(getComputedStyle(freshRounded).borderRadius).toBe("4px");
    expect(getComputedStyle(freshTen).borderRadius).toBe("10px");
  });

  it("clamps the block git indicator to 2px on rounded themes and 0px on terminal", () => {
    // happy-dom drops CSS math functions like `min()` inside `border-radius`,
    // so assert the exact clamp declaration on the indicator rule.
    const terminalCss = readFileSync(join(process.cwd(), "src/theme-terminal.css"), "utf8");
    const rule = terminalCss.match(
      /:root\[data-tabs="block"\]\s+\[data-pane-tab-strip\]\s+\[data-tab-git-indicator\]\s*{[^}]*}/s,
    )?.[0];
    expect(rule).toContain("border-radius: min(2px, var(--radius, 2px));");
  });
});
