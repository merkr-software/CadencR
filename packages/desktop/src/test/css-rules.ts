import { readFileSync } from "node:fs";

/**
 * The flat rules of a stylesheet, comments dropped and whitespace collapsed, for
 * tests that pin a cascade neither happy-dom nor jsdom computes. Nested blocks
 * (`@media`) come back as their inner rules only.
 */
export function readCssRules(url: URL): { selector: string; body: string }[] {
  const css = readFileSync(url, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return [...css.matchAll(/([^{}]+){([^{}]*)}/g)].map((match) => ({
    selector: match[1].replace(/\s+/g, " ").trim(),
    body: match[2].replace(/\s+/g, " ").trim(),
  }));
}
