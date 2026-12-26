import { existsSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

const kitRoot = new URL("../", import.meta.url);
const desktopSrc = new URL("../../desktop/src/", import.meta.url);

/** Keep Radix imports granular and reject new dependencies on app-only modules. */
const ALLOWED_IMPORTS = new Set([
  "react",
  "radix-ui/checkbox",
  "radix-ui/context-menu",
  "radix-ui/dropdown-menu",
  "radix-ui/popover",
  "radix-ui/progress",
  "radix-ui/scroll-area",
  "radix-ui/select",
  "radix-ui/separator",
  "radix-ui/slot",
  "radix-ui/switch",
  "radix-ui/tabs",
  "radix-ui/tooltip",
  "class-variance-authority",
  "lucide-react",
  "clsx",
  "tailwind-merge",
  // Types only.
  "./types",
]);

function specifiers(source: string): string[] {
  return [...source.matchAll(/(?:import|export)[^"']*?from\s+["']([^"']+)["']/g)].map((m) => m[1]!);
}

function desktopFile(alias: string): URL {
  const base = alias.replace(/^@\//, "");
  const candidate = [".tsx", ".ts"]
    .map((ext) => new URL(base + ext, desktopSrc))
    .find((url) => existsSync(url));
  if (!candidate) throw new Error(`Cannot find desktop module ${alias}`);
  return candidate;
}

/** What `markdown.tsx` compiles from the desktop, besides `cn`. */
const MARKDOWN_MODULES = [
  "@/components/markdown/highlight-cache",
  "@/components/markdown/shared/classes",
  "@/components/markdown/shared/prose",
  "@/components/pr-markdown",
];
const MARKDOWN_IMPORTS = new Set([
  "react",
  "react/jsx-runtime",
  "lucide-react",
  "streamdown",
  "lowlight",
  "highlight.js/lib/languages/ini",
  "hast-util-to-jsx-runtime",
  "@/lib/utils",
]);

describe("the Markdown entry", () => {
  const kitFiles = ["markdown", "markdown-code", "markdown-depth", "markdown-image"].map((name) => {
    const file = new URL(`src/${name}.tsx`, kitRoot);
    return readFileSync(existsSync(file) ? file : new URL(`src/${name}.ts`, kitRoot), "utf8");
  });

  it("compiles only the desktop modules listed here", () => {
    const used = kitFiles.flatMap(specifiers).filter((s) => s.startsWith("@/"));
    expect([...new Set(used)].filter((s) => s !== "@/lib/utils").sort()).toEqual(MARKDOWN_MODULES);
  });

  it.each(MARKDOWN_MODULES)("%s imports no app-only module", (alias) => {
    const imports = specifiers(readFileSync(desktopFile(alias), "utf8"));
    expect(imports.filter((s) => !MARKDOWN_IMPORTS.has(s))).toEqual([]);
  });

  it("gives every desktop color it reads its value in a tab", () => {
    const css = readFileSync(new URL("markdown.css", kitRoot), "utf8");
    const read = [
      ...MARKDOWN_MODULES.map((alias) => readFileSync(desktopFile(alias), "utf8")),
      readFileSync(new URL("dist/highlight.css", kitRoot), "utf8"),
    ].flatMap((source) => [...source.matchAll(/var\((--[a-z0-9-]+)\)/g)].map((m) => m[1]!));
    expect(read.length).toBeGreaterThan(10);
    for (const name of new Set(read))
      expect(css, name).toContain(`${name}: var(--cadencr-${name.slice(2)});`);
  });

  it("stays out of the main entry", () => {
    const main = readFileSync(new URL("dist/index.js", kitRoot), "utf8");
    expect(main).not.toMatch(/micromark|streamdown|lowlight/);
  });
});

/** The desktop files of the diff, which it shares with the Git tab. */
const DIFF_MODULES = ["PierreDiff", "diff-css", "pierre-theme"].map(
  (name) => `@/components/diff/shared/${name}`,
);
const DIFF_IMPORTS =
  /^(react|\.\/[a-z-]+|@pierre\/diffs(\/react)?|@pierre\/theming(\/themes)?|@\/lib\/(utils|diff-render-diagnostics))$/;

describe("the diff entry", () => {
  const read = (path: string): string => readFileSync(new URL(path, kitRoot), "utf8");

  it("compiles only the shared desktop files", () => {
    const used = ["src/diff.tsx", "src/diff/theme.ts"].flatMap((file) => specifiers(read(file)));
    expect([...new Set(used)].filter((s) => /^@\/(?!lib\/utils)/.test(s)).sort()).toEqual(
      DIFF_MODULES.filter((alias) => !alias.endsWith("/diff-css")), // By way of PierreDiff.
    );
  });

  it.each(DIFF_MODULES)("%s imports no app-only module", (alias) => {
    const imports = specifiers(readFileSync(desktopFile(alias), "utf8"));
    expect(imports.filter((s) => !DIFF_IMPORTS.test(s))).toEqual([]);
  });

  it("stays out of the other entries", () => {
    for (const entry of ["index", "markdown"])
      expect(read(`dist/${entry}.js`), entry).not.toContain("diffs-container");
  });
});

describe("re-exported desktop modules", () => {
  const index = readFileSync(new URL("src/index.ts", kitRoot), "utf8");
  const reexported = specifiers(index);

  const desktopModules = reexported.filter((s) => s.startsWith("@/"));
  const kitModules = reexported.filter((s) => !s.startsWith("@/"));

  it("are desktop modules or kit-native primitives", () => {
    expect(desktopModules.length).toBeGreaterThan(10);
    expect(kitModules.sort()).toEqual(["./card", "./empty-state", "./label"]);
  });

  it.each(desktopModules)("%s imports no app-only module", (alias) => {
    const imports = specifiers(readFileSync(desktopFile(alias), "utf8"));
    const offending = imports.filter((s) =>
      s.startsWith("@/")
        ? s !== "@/lib/utils" && !desktopModules.includes(s)
        : !ALLOWED_IMPORTS.has(s),
    );
    expect(offending).toEqual([]);
  });
});

describe("dist/index.js", () => {
  it.each(["index", "markdown", "diff"])("%s keeps only React external", (entry) => {
    const bundle = readFileSync(new URL(`dist/${entry}.js`, kitRoot), "utf8");
    const external = new Set(
      [...bundle.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]),
    );
    expect([...external].every((s) => /^react(-dom)?($|\/)/.test(s))).toBe(true);
  });

  it("renders desktop components with their token classes", async () => {
    const kit = await import(new URL("dist/index.js", kitRoot).href);
    const html = renderToStaticMarkup(createElement(kit.Button, { variant: "default" }, "Go"));
    expect(html).toContain("bg-primary");
    expect(html).toContain('data-slot="button"');
    expect(kit.cn("p-2", "p-4")).toBe("p-4");
  });

  it("renders the kit-native primitives with token classes", async () => {
    const kit = await import(new URL("dist/index.js", kitRoot).href);
    const card = renderToStaticMarkup(
      createElement(
        kit.Card,
        null,
        createElement(
          kit.CardHeader,
          null,
          createElement(kit.CardTitle, null, "Pipelines"),
          createElement(kit.CardDescription, null, "Last run"),
        ),
        createElement(kit.CardContent, null, "body"),
        createElement(kit.CardFooter, null, "footer"),
      ),
    );
    expect(card).toContain('data-slot="card"');
    expect(card).toContain("bg-surface-sunken");
    expect(card).toContain("rounded-xl");
    expect(card).toContain("text-muted-foreground");
    expect(card).toContain('data-slot="card-footer"');
    const label = renderToStaticMarkup(createElement(kit.Label, { htmlFor: "x" }, "Name"));
    expect(label).toBe(
      '<label data-slot="label" class="flex items-center gap-2 text-sm leading-none font-medium select-none peer-disabled:cursor-not-allowed peer-disabled:opacity-50" for="x">Name</label>',
    );
    const empty = renderToStaticMarkup(
      createElement(kit.EmptyState, {
        icon: createElement("svg"),
        title: "No changes",
        description: "This feature has no changed files yet.",
        action: createElement(kit.Button, null, "Refresh"),
      }),
    );
    expect(empty).toContain("No changes");
    expect(empty).toContain("<svg>");
    expect(empty).toContain('data-slot="button"');
  });

  it("ships the fonts fonts.css points at", () => {
    const fonts = readFileSync(new URL("fonts.css", kitRoot), "utf8");
    const urls = [...fonts.matchAll(/url\("\.\/([^"]+)"\)/g)].map((m) => m[1]!);
    expect(urls.length).toBe(7);
    for (const url of urls) expect(existsSync(new URL(url, kitRoot)), url).toBe(true);
  });
});
