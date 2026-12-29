import { readFileSync } from "node:fs";

/** A stylesheet without its comments. */
export function readCss(url: URL): string {
  return readFileSync(url, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
}

/**
 * The flat rules of a stylesheet, comments dropped and whitespace collapsed, for
 * tests that pin a cascade neither happy-dom nor jsdom computes. Nested blocks
 * (`@media`) come back as their inner rules only: see `cssSelectors`.
 */
export function readCssRules(url: URL): { selector: string; body: string }[] {
  return [...readCss(url).matchAll(/([^{}]+){([^{}]*)}/g)].map((match) => ({
    selector: match[1].replace(/\s+/g, " ").trim(),
    body: match[2].replace(/\s+/g, " ").trim(),
  }));
}

/** Every selector of `css` as written, those of rules that hold nested ones included. */
export function cssSelectors(css: string): string[] {
  return [...css.matchAll(/([^{};]+){/g)]
    .map((match) => match[1].replace(/\s+/g, " ").trim())
    .filter((selector) => !selector.startsWith("@"));
}
