import { build } from "vite";
import { describe, expect, it } from "vitest";
import { VISUAL_ICON_TABLE } from "../src/lib/visuals/visual-icon-data";
import { lucideIconTable, visualLucideIconsPlugin } from "./visual-lucide-icons";

/** Loading every Lucide module takes a second or two, more on a busy runner. */
const TIMEOUT = { timeout: 30_000 };

describe("lucideIconTable", () => {
  it("has current and former icon names, and the kit's own icons unchanged", TIMEOUT, async () => {
    const table = await lucideIconTable();
    expect(table.layout?.length).toBeGreaterThan(0);
    expect(table.layout).toEqual(table["panels-top-left"]);
    expect(table["alert-triangle"]).toEqual(table["triangle-alert"]);
    expect(table).toMatchObject(VISUAL_ICON_TABLE);
  });
});

describe("visualLucideIconsPlugin", () => {
  it("serves the table as one module", TIMEOUT, async () => {
    const entry = "\0entry";
    const output = await build({
      configFile: false,
      logLevel: "silent",
      plugins: [
        visualLucideIconsPlugin(),
        {
          name: "entry",
          resolveId: (id) => (id === entry ? id : null),
          load: (id) =>
            id === entry ? 'import icons from "visual-lib:lucide"; export default icons;' : null,
        },
      ],
      build: {
        write: false,
        copyPublicDir: false,
        rolldownOptions: {
          input: entry,
          preserveEntrySignatures: "strict",
          output: { format: "es" },
        },
      },
    });
    const [result] = Array.isArray(output) ? output : [output];
    if (!result || !("output" in result)) throw new Error("expected an in-memory build");
    expect(result.output).toHaveLength(1);
    const [chunk] = result.output;
    const url = `data:text/javascript;base64,${Buffer.from(chunk.code).toString("base64")}`;
    const served: unknown = await import(/* @vite-ignore */ url);
    expect(served).toMatchObject({ default: { layout: (await lucideIconTable()).layout } });
  });
});
