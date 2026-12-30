import { globSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { readCss } from "@/test/css-rules";

/**
 * The production build (Lightning CSS) turns an `animation` shorthand that names
 * no keyframes into `animation: none`: an `animation-name` set by another rule
 * then plays for 0s. It only shows in the packaged app.
 */
it("names the keyframes in every animation shorthand", () => {
  const sheets = globSync("**/*.css", { cwd: __dirname }).map((file) => ({
    file,
    css: readCss(pathToFileURL(join(__dirname, file))),
  }));
  const known = new Set(
    sheets.flatMap(({ css }) =>
      [...css.matchAll(/@keyframes\s+([\w-]+)/g)].map(([, name]) => name),
    ),
  );
  const nameless = sheets.flatMap(({ file, css }) =>
    [...css.matchAll(/(?<![\w-])animation:\s*([^;}]+)/g)]
      .map(([, value]) => value.trim())
      .filter((value) => !/^(none|inherit)\b|var\(/.test(value))
      .filter((value) => !value.split(/[\s,]+/).some((word) => known.has(word)))
      .map((value) => `${file}: ${value}`),
  );
  expect(known.size).toBeGreaterThan(0);
  expect(nameless).toEqual([]);
});
