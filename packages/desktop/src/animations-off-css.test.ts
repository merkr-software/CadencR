// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/**
 * The kill-switch shortens animations instead of removing them, for the
 * `animationend` Radix waits for. A loop also needs an end, or it runs a cycle
 * per frame for as long as the app is open.
 */
describe("animations off CSS", () => {
  afterEach(() => {
    delete document.documentElement.dataset.animations;
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it.each([
    ["on", "infinite", "1s"],
    ["off", "1", "0.001ms"],
  ])("with animations %s, a loop plays %s time(s) of %s", (animations, count, duration) => {
    const sheet = document.createElement("style");
    sheet.textContent = `.loop { animation-duration: 1s; animation-iteration-count: infinite; }
      ${readFileSync(join(process.cwd(), "src/theme.css"), "utf8")}`;
    document.head.append(sheet);
    document.documentElement.dataset.animations = animations;
    const loop = document.createElement("div");
    loop.className = "loop";
    document.body.append(loop);

    const style = getComputedStyle(loop);
    expect(style.animationIterationCount).toBe(count);
    expect(style.animationDuration).toBe(duration);
  });
});
