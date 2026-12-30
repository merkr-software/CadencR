import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cssSelectors, readCss } from "@/test/css-rules";

const SRC = new URL("./", import.meta.url);

/** Cuts `text` where `separator` matches, but not inside `()` or `[]`. */
function split(text: string, separator: RegExp): string[] {
  const parts = [""];
  let depth = 0;
  for (const char of text) {
    if (char === "(" || char === "[") depth++;
    if (depth === 0 && separator.test(char)) parts.push("");
    else parts[parts.length - 1] += char;
    if (char === ")" || char === "]") depth--;
  }
  return parts;
}

/**
 * Whether a compound of the selector has a `:has()` and nothing else that says
 * which element it is. A bare tag does say it, loosely: prefer a class.
 * `subjectNamed`: the `:is()` or `:not()` around the selector already names the
 * element its last compound is about.
 */
function unscopedHas(selector: string, subjectNamed = false): boolean {
  return split(selector, /,/).some((complex) =>
    split(complex.trim(), /[\s>+~]/).some((compound, index, compounds) => {
      // Each piece: a simple selector, or `not(…)`, `is(…)`, `has(…)`.
      const pieces = split(compound, /:/).filter(Boolean);
      const named =
        (subjectNamed && index === compounds.length - 1) ||
        /^[^:*]/.test(compound) ||
        pieces.some((piece) => piece === "root" || /^[^(]*[.#[]/.test(piece));
      return pieces.some((piece) => {
        const [, name, args] = /^([\w-]+)\((.*)\)$/s.exec(piece) ?? [];
        if (name === "has") return !named;
        return ["not", "is", "where"].includes(name) && unscopedHas(args, named);
      });
    }),
  );
}

/**
 * `.card :has(> .stop)` asks the question of every element of the page: whatever
 * stands before it, Chromium then restyles the whole app each time an element is
 * inserted. A streamed reply inserts some ten times a second, and dropped frames
 * each time for a rule of the Agents page that matched nothing in it. Name the
 * element that has: `.card .stop-slot`, or `.card .slot:has(> .stop)`.
 */
describe("unscoped :has()", () => {
  it.each([
    [".pane [data-card][data-running] :has(> [data-action])", true],
    [".pane [data-card] > :has([contenteditable])", true],
    [".pane :not(:has(> .stop))", true],
    [".pane :hover:has(> .stop)", true],
    [".pane *:has(> .stop)", true],
    ["& :has(+ .menu) > .send", true],
    [".card:not(:has(> .stop) *)", true],
    [".pane .slot:has(> .stop)", false],
    [".pane :is([data-card], .slot:has(> .stop))", false],
    [".pane .card:not(:focus-within, :has([aria-expanded]))", false],
    ["&:has(> .stop)", false],
    [":root.standalone:has(.dialog)", false],
  ])("tells whether %s is", (selector, unscoped) => {
    expect(unscopedHas(selector)).toBe(unscoped);
  });

  it("is looked for in every rule, nested or holding nested ones", () => {
    const css = "@media print { .a { order: 1; & .b { order: 2; } } } .c, .d {}";
    expect(cssSelectors(css)).toEqual([".a", "& .b", ".c, .d"]);
  });

  it("is in no stylesheet of the app", () => {
    const sheets = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((path) =>
      path.endsWith(".css"),
    );
    expect(sheets).toContain("agents-view.css");
    const found = sheets.flatMap((path) =>
      cssSelectors(readCss(new URL(path, SRC)))
        .filter((selector) => unscopedHas(selector))
        .map((selector) => `${path}: ${selector}`),
    );
    expect(found).toEqual([]);
  });
});
