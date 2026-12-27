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
});
