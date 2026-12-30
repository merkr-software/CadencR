import { INK, INK_LIGHT } from "@cadencr/brand";
import { describe, expect, it } from "vitest";
import { readCssRules } from "@/test/css-rules";

describe("prompt-reference.css", () => {
  it("fits the line without aligning on a baseline, which WebKit misplaces on a clipped box", () => {
    const rules = readCssRules(new URL("./prompt-reference.css", import.meta.url));
    const token = rules.find((rule) => rule.selector === ".prompt-reference")?.body;
    expect(token).toContain("vertical-align: top;");
    expect(token).toContain("margin-block: 2px;");
    expect(token).toContain("line-height: calc(1lh - 4px);");
  });

  it("draws the Cadencr mark with the theme's primary core and the brand's ring inks", () => {
    const rules = readCssRules(new URL("./prompt-reference.css", import.meta.url));
    const mark = '.prompt-reference[data-prompt-reference="cadencr"]::before';
    const light = rules.find((rule) => rule.selector === mark)?.body;
    const dark = rules.find((rule) => rule.selector === `:root[data-appearance="dark"] ${mark}`);
    expect(light).toMatch(/radial-gradient\([^;]*var\(--primary\) [^;]*var\(--mark-ink\)/);
    expect(light).toContain(`--mark-ink: ${INK_LIGHT};`);
    expect(dark?.body).toContain(`--mark-ink: ${INK};`);
  });
});
