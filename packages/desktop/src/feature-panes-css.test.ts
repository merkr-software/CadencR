// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * A card on the top edge lowers the root pane's tab strip with top padding so
 * both strips line up. Block tabs paint their track on the whole strip, so the
 * lowered strip must clip it to the content box, or a band of track color
 * shows above the root tabs (and the drag wash with it).
 */
describe("feature panes CSS", () => {
  let sheet: HTMLStyleElement;
  let shell: HTMLDivElement;
  let strip: HTMLDivElement;

  beforeEach(() => {
    sheet = document.createElement("style");
    sheet.textContent = ["feature-panes.css", "theme-terminal.css"]
      .map((file) => readFileSync(join(process.cwd(), "src", file), "utf8"))
      .join("\n");
    document.head.append(sheet);
    shell = document.createElement("div");
    shell.dataset.featureLayoutShell = "";
    shell.dataset.hasFloatingPane = "true";
    const frame = document.createElement("div");
    frame.dataset.paneFrame = "root";
    const pane = document.createElement("div");
    pane.dataset.paneRoot = "";
    strip = document.createElement("div");
    strip.dataset.paneTabStrip = "";
    pane.append(strip);
    frame.append(pane);
    shell.append(frame);
    document.body.append(shell);
  });

  afterEach(() => {
    shell.remove();
    sheet.remove();
    delete document.documentElement.dataset.tabs;
  });

  it("keeps a block track behind the tabs of the root strip lowered beside a top card", () => {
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
    document.documentElement.dataset.tabs = "block";
    expect(getComputedStyle(strip).backgroundClip).not.toBe("content-box");
    document.documentElement.dataset.tabs = "segmented";
    shell.dataset.rootBesideTopCard = "";
    expect(getComputedStyle(strip).backgroundClip).not.toBe("content-box");
  });
});
