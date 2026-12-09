import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Neither happy-dom nor jsdom computes this cascade, so this pins the rules.
 * The page shell stops clipping to its rounded corner only where the root pane
 * paints that corner itself: a solo feature page. The Agents page grid also
 * carries `data-feature-layout-shell`, its rows scroll through the corner, and
 * there the rounded clip must stay.
 */
function cssRules(file: string): string {
  return readFileSync(new URL(file, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
}

function rules(css: string): { selector: string; body: string }[] {
  return [...css.matchAll(/([^{}]+){([^{}]*)}/g)].map((match) => ({
    selector: match[1].replace(/\s+/g, " ").trim(),
    body: match[2].replace(/\s+/g, " ").trim(),
  }));
}

describe("rail page corner CSS", () => {
  const corner = rules(cssRules("./rail-page-corner.css"));

  it("only applies to a solo feature page in the desktop rail chassis", () => {
    expect(corner.length).toBeGreaterThan(0);
    for (const { selector } of corner) {
      expect(selector).toMatch(
        /^:root\[data-chassis="rail"\]:where\(:not\(\[data-shell="phone"\]\)\)/,
      );
      expect(selector).toContain(
        '[data-feature-layout-shell]:not([data-has-floating-pane="true"])',
      );
      expect(selector).toContain(':has( > [data-pane-frame="root"] )');
      expect(selector).toContain(':not([data-feature-chrome="embedded"] *)');
    }
  });

  it("moves the clip off the rounded shell and rounds the root pane instead", () => {
    const shell = corner.find(({ selector }) => selector.endsWith("*)"));
    expect(shell?.body).toBe("overflow: visible;");
    const frame = corner.find(({ selector }) => selector.endsWith('> [data-pane-frame="root"]'));
    expect(frame?.body).toBe("overflow: hidden;");
    const pane = corner.find(({ selector }) => selector.endsWith("> [data-pane-root]"));
    expect(pane?.body).toContain("border-top-left-radius: max(0px, var(--page-corner) - 1px);");
  });

  it("is imported unlayered right after the chrome rules that set the corner", () => {
    const imports = [...cssRules("./index.css").matchAll(/@import\s+"([^"]+)"([^;]*);/g)];
    const order = imports.map(([, path]) => path);
    const at = order.indexOf("./rail-page-corner.css");
    expect(imports[at]?.[2].trim()).toBe("");
    expect(order[at - 1]).toBe("./theme-chrome.css");
    expect(at).toBeGreaterThan(order.indexOf("tailwindcss"));
  });
});
