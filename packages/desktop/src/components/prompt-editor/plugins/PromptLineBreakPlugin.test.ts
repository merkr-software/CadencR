import { describe, expect, it } from "vitest";
import { nextItemPrefix } from "./PromptLineBreakPlugin";

describe("nextItemPrefix", () => {
  it.each([
    ["- one", "- "],
    ["  * nested", "  * "],
    ["9. nine", "10. "],
    ["1) one", "2) "],
    ["- [x] done", "- [ ] "],
    ["3. [ ] box", "4. [ ] "],
    ["- [x](https://a.b)", "- "],
    ["prose", null],
    ["-no space", null],
  ])("continues %j with %j", (text, prefix) => {
    expect(nextItemPrefix(text)).toBe(prefix);
  });
});
