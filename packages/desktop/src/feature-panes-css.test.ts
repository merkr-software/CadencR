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
 * A card on the top edge lowers the root pane's tab strip with top padding so
 * both strips line up. Block tabs paint their track on the whole strip, so the
 * lowered strip must clip it to the content box, or a band of track color
 * shows above the root tabs (and the drag wash with it).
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

  function mountRootStrip(): HTMLDivElement {
    const frame = document.createElement("div");
    frame.dataset.paneFrame = "root";
    const pane = document.createElement("div");
    pane.dataset.paneRoot = "";
    const strip = document.createElement("div");
    strip.dataset.paneTabStrip = "";
    pane.append(strip);
    frame.append(pane);
    shell.append(frame);
    return strip;
  }

  it("keeps a block track behind the tabs of the root strip lowered beside a top card", () => {
    const strip = mountRootStrip();
    document.documentElement.dataset.tabs = "block";
    shell.dataset.rootBesideTopCard = "";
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

  it("leaves strips without the drop and other tab styles painted to the border", () => {
    const strip = mountRootStrip();
    document.documentElement.dataset.tabs = "block";
    expect(getComputedStyle(strip).backgroundClip).not.toBe("content-box");
    document.documentElement.dataset.tabs = "segmented";
    shell.dataset.rootBesideTopCard = "";
    expect(getComputedStyle(strip).backgroundClip).not.toBe("content-box");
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
