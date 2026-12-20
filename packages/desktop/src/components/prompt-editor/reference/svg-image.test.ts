import { getIconForFile, FileIcon } from "@react-symbols/icons/utils";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { KNOWN_EXTENSIONS } from "../file-reference-extensions";
import { svgIconImage } from "./svg-image";

function markupOf(image: string): string {
  const encoded = /^url\("data:image\/svg\+xml,([^"]*)"\)$/.exec(image)?.[1];
  expect(encoded).toBeDefined();
  return decodeURIComponent(encoded ?? "");
}

describe("svgIconImage", () => {
  it("writes the markup React renders, for every file icon a reference can show", () => {
    const names = [...KNOWN_EXTENSIONS].flatMap((name) => [`a.${name}`, `a.test.${name}`, name]);
    expect(names.length).toBeGreaterThan(300);
    for (const fileName of names) {
      const size = { width: 16, height: 16 };
      const rendered = renderToStaticMarkup(createElement(FileIcon, { fileName, ...size }));
      expect(markupOf(svgIconImage(getIconForFile({ fileName, ...size }))), fileName).toBe(
        rendered,
      );
    }
  });

  it("escapes attribute values", () => {
    const icon = createElement("svg", { id: 'a"<b>&' });
    expect(markupOf(svgIconImage(icon))).toBe('<svg id="a&quot;&lt;b>&amp;"></svg>');
  });
});
