import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { elementSource } from "./element-source";
import type { ReactNode, ReactProbe } from "./probe-schema";
import { inlineMap, loadedScripts, sourceMap } from "./test-scripts";
import { conversationFolder } from "./workspace-file";

const ORIGIN = "http://localhost:5173";
const APP = `export function App() {
  return (
    <main>
      <h1 className="title">Hello</h1>
      <Button kind="primary">Save</Button>
    </main>
  );
}
`;
const BUTTON = `export function Button(props) {
  return <button type="button" {...props} />;
}
`;

let root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "cadencr-react-")));
  await mkdir(path.join(root, "src"));
  await writeFile(path.join(root, "src/App.tsx"), APP);
  await writeFile(path.join(root, "src/Button.tsx"), BUTTON);
});
afterEach(() => rm(root, { recursive: true, force: true }));

/** Vite's output: one call a line, the real path as a string, an inline map. */
function pageScripts(folder = root) {
  const app = [
    `const _jsxFileName = "${folder}/src/App.tsx";`,
    `_jsxDEV("h1", { className: "title", children: "Hello" }, void 0, false, { fileName: _jsxFileName, lineNumber: 34, columnNumber: 7 }, this)`,
    `_jsxDEV(Button, { kind: "primary", children: "Save" }, void 0, false, { fileName: _jsxFileName, lineNumber: 35, columnNumber: 7 }, this)`,
  ].join("\n");
  const button = [
    `const _jsxFileName = "${folder}/src/Button.tsx";`,
    `_jsxDEV("button", { type: "button", ...props }, void 0, false, { fileName: _jsxFileName, lineNumber: 21, columnNumber: 10 }, this)`,
  ].join("\n");
  return {
    [`${ORIGIN}/src/App.tsx`]:
      app +
      inlineMap(
        sourceMap("App.tsx", APP, [
          [1, 0, 3, 6],
          [2, 0, 4, 6],
        ]),
      ),
    [`${ORIGIN}/src/Button.tsx`]:
      button + inlineMap(sourceMap("Button.tsx", BUTTON, [[1, 0, 1, 9]])),
    [`${ORIGIN}/node_modules/.vite/deps/lib.js`]: `jsx("i", {})`,
  };
}

const stack = (...frames: string[]) =>
  ["Error: react-stack-top-frame", `at jsxDEV (${ORIGIN}/node_modules/.vite/deps/react.js:1:1)`]
    .concat(frames.map((frame) => `at ${frame}`))
    .join("\n    ");
const IN_APP = `App (${ORIGIN}/src/App.tsx`;

function node(
  name: string,
  from: Partial<ReactNode>,
  props: Record<string, string> = {},
): ReactNode {
  const list = Object.entries(props).map(([key, value]): [string, string] => [key, value]);
  return {
    name,
    source: null,
    stack: null,
    render: "last",
    index: 0,
    props: { complete: true, list },
    ...from,
  };
}
function probe(host: ReactNode, owners: ReactNode[] = [], outer = false): ReactProbe {
  return { framework: "react", host, owners, outer };
}
async function find(target: ReactProbe, scripts = pageScripts()) {
  const folder = await conversationFolder(root);
  if (!folder) throw new Error("no folder");
  return elementSource({ positions: loadedScripts(scripts), folder }, target);
}

const h1 = { className: "title", children: "Hello" };
const heading = node("h1", { stack: stack(`${IN_APP}:2:1)`) }, h1);

describe("React 19", () => {
  it("gives the line of the element from the stack of its creation", async () => {
    expect(await find(probe(heading, [node("App", {})]))).toEqual({
      framework: "react",
      component: "App",
      element: { path: "src/App.tsx", line: 4, column: 7 },
      primary: "element",
    });
  });

  it("puts the place a shared component is used first, its definition second", async () => {
    const host = node(
      "button",
      { stack: stack(`Button (${ORIGIN}/src/Button.tsx:2:1)`) },
      { type: "button" },
    );
    const owner = node("Button", { stack: stack(`${IN_APP}:3:1)`) }, { kind: "primary" });
    expect(await find(probe(host, [owner], true))).toEqual({
      framework: "react",
      component: "Button",
      element: { path: "src/Button.tsx", line: 2, column: 10 },
      usage: { path: "src/App.tsx", line: 5, column: 7 },
      primary: "usage",
    });
  });

  it("gives the project's code that uses a library, never the library", async () => {
    const library = `Lib (${ORIGIN}/node_modules/.vite/deps/lib.js:1:1)`;
    const host = node("i", { stack: stack(library, "Object.react-stack-bottom-frame (x.js:1:1)") });
    const owner = node("Button", { stack: stack(`${IN_APP}:3:1)`) }, { kind: "primary" });
    expect(await find(probe(host, [owner], true))).toEqual({
      framework: "react",
      component: "Button",
      usage: { path: "src/App.tsx", line: 5, column: 7 },
      primary: "usage",
    });
  });

  it("follows a line that moved since the page loaded", async () => {
    await writeFile(path.join(root, "src/App.tsx"), `// new\n// lines\n${APP}`);
    expect((await find(probe(heading)))?.element?.line).toBe(6);
    await writeFile(path.join(root, "src/App.tsx"), APP.replace("Hello", "Bye"));
    expect((await find(probe(heading)))?.element).toEqual({
      path: "src/App.tsx",
      line: null,
      column: null,
    });
  });

  it("gives nothing for a page served from another folder", async () => {
    const other = await realpath(await mkdtemp(path.join(tmpdir(), "cadencr-other-")));
    await mkdir(path.join(other, "src"));
    await writeFile(path.join(other, "src/App.tsx"), APP);
    expect(await find(probe(heading), pageScripts(other))).toBeNull();
    expect(await find(probe(heading), pageScripts("/app"))).toBeNull(); // a container
    await rm(other, { recursive: true });
  });

  it("gives nothing when the code there cannot have made the element", async () => {
    expect(await find(probe(node("h2", { stack: heading.stack }, h1)))).toBeNull();
    expect(await find(probe(node("h1", { stack: heading.stack }, { className: "x" })))).toBeNull();
    expect(await find(probe(node("h1", { stack: stack(`${IN_APP}:1:1)`) })))).toBeNull();
    expect(
      await find(probe(node("h1", { stack: stack("App (https://evil.test/a.js:1:1)") }))),
    ).toBeNull();
    expect(await find(probe(node("h1", { stack: "nonsense" })))).toBeNull();
  });
});

describe("React 19, for what a component returned after its first render", () => {
  const FILE_ALONE = { path: "src/App.tsx", line: null, column: null };
  const USE = { line: 3, column: 10 };

  /** `first` is the text whose tag the page showed first. */
  async function after(
    code: string,
    first: string,
    shown: ReactNode,
    onDisk = code,
    reloaded?: string,
  ) {
    await writeFile(path.join(root, "src/App.tsx"), code);
    const before = code.slice(0, code.indexOf(first)).split("\n");
    const at: [number, number] = [before.length - 1, before.at(-1)?.length ?? 0];
    const scripts: Record<string, string> = pageScripts();
    scripts[`${ORIGIN}/src/App.tsx`] =
      `const _jsxFileName = "${root}/src/App.tsx";\njsx()` +
      inlineMap(sourceMap("App.tsx", code, [[1, 0, ...at]]));
    if (reloaded)
      scripts[`${ORIGIN}/src/App.tsx?t=1`] =
        `const _jsxFileName = "${root}/src/App.tsx";\njsx()` +
        inlineMap(sourceMap("App.tsx", reloaded, [[1, 0, 0, 0]]));
    const main = `const _jsxFileName = "${root}/src/main.tsx";\njsx()`;
    const mainCode = "\n\n  render(<Loader />);\n";
    await writeFile(path.join(root, "src/main.tsx"), mainCode);
    scripts[`${ORIGIN}/src/main.tsx`] =
      main + inlineMap(sourceMap("main.tsx", mainCode, [[1, 0, 2, 9]]));
    await writeFile(path.join(root, "src/App.tsx"), onDisk);
    const owner = node("Loader", { stack: stack(`main (${ORIGIN}/src/main.tsx:2:1)`) });
    return elementSource(
      { positions: loadedScripts(scripts), folder: (await conversationFolder(root))! },
      probe(shown, [owner], true),
    );
  }
  const shown = (name: string, props: Record<string, string>, index = 0, caller = "Loader") =>
    node(
      name,
      {
        stack: stack(
          `${caller} (${ORIGIN}/src/App.tsx:2:1)`,
          "Object.react_stack_bottom_frame (r.js:1:1)",
        ),
        render: "returned",
        index,
      },
      props,
    );
  const loader = (...body: string[]) => ["function Loader(props) {", ...body, "}", ""].join("\n");

  it("gives the only tag the component can return", async () => {
    const code = loader(
      "  if (props.wait) return <p>Wait</p>;",
      '  return <div className="a">ok</div>;',
    );
    const source = await after(code, "<p>", shown("div", { className: "a", children: "ok" }));
    expect(source?.element).toEqual({ path: "src/App.tsx", line: 3, column: 10 });
  });

  it("gives the file alone when several can", async () => {
    const code = loader(
      "  if (props.wait) return <div>Wait</div>;",
      '  return <div className="a">ok</div>;',
    );
    const source = await after(code, "<div>", shown("div", { className: "a", children: "ok" }));
    expect(source?.element).toEqual(FILE_ALONE);
  });

  it("counts a tag whose name is a variable", async () => {
    const code = loader(
      '  const Tag = props.big ? "h1" : "h2";',
      '  if (props.wait) return <h1 className="t">Wait</h1>;',
      '  return <Tag className="t">ok</Tag>;',
    );
    const source = await after(code, "<h1", shown("h1", { className: "t", children: "ok" }));
    expect(source?.element).toEqual(FILE_ALONE);
  });

  it("gives the use of a component that can return what it was given", async () => {
    for (const given of [
      "props.children(props.data)",
      "props.page",
      "renderPage()",
      "page ?? null",
    ]) {
      const code = loader(`  return props.ready ? ${given} : <div>Loading</div>;`);
      const source = await after(code, "<div>", shown("div", { className: "list" }));
      expect(source).toEqual({
        framework: "react",
        component: "Loader",
        usage: { path: "src/main.tsx", ...USE },
        primary: "usage",
      });
    }
  });

  it("does not take the one that gave the first element for the one that shows it", async () => {
    // Loader first showed the <div> it was given, then its own, in its own file.
    const code = `function App(props) {
  return (
    <div>
      <Loader wait={props.wait}>
        <div>secret</div>
      </Loader>
    </div>
  );
}
`;
    const secret = shown("div", { children: "Please wait" }, 0, "App");
    const source = await after(code, "<div>secret", secret);
    expect(source?.element).toBeUndefined();
    expect(source?.usage?.path).toBe("src/main.tsx");
  });

  it("finds the component again after an edit that moved its old tag to another one", async () => {
    const before = loader("  return <div>row</div>;");
    const after2 = `${loader("  return <div><Title /></div>;")}function Title() {\n  return <div>row</div>;\n}\n`;
    const source = await after(before, "<div>", shown("div", {}), after2, after2);
    expect(source?.element?.line).toBe(2);
  });

  it("does not let an attribute rewritten by a compiler decide between two tags", async () => {
    const code = loader(
      "  if (props.wait) return <div>Wait</div>;",
      '  return <div id="a">ok</div>;',
    );
    const source = await after(code, "<div>", shown("div", { id: "scoped-a", children: "ok" }));
    expect(source?.element).toEqual(FILE_ALONE);
  });

  it("gives the use of the component when another function made the element", async () => {
    const code = `const row = () => <div>Row</div>;\n${loader("  return props.page ?? row();")}`;
    const inRow = shown("div", { children: "Row" }, 0, "row");
    inRow.stack = stack(
      `row (${ORIGIN}/src/App.tsx:2:1)`,
      `Loader (${ORIGIN}/src/App.tsx:9:1)`,
      "react-stack-bottom-frame (r.js:1:1)",
    );
    const source = await after(code, "<div>", inRow);
    expect(source?.element).toBeUndefined();
    expect(source?.usage?.path).toBe("src/main.tsx");
  });

  it("tells the children of a fragment by their place", async () => {
    const code = loader(
      "  return (",
      "    <>",
      "      <p>one</p>",
      "      {props.more && <p>two</p>}",
      "      {props.list.map(draw)}",
      "      <p>three</p>",
      "    </>",
      "  );",
    );
    const line = async (index: number) =>
      (await after(code, "<p>one", shown("p", { children: "x" }, index)))?.element?.line;
    expect([await line(0), await line(1), await line(2), await line(3)]).toEqual([
      4,
      5,
      undefined,
      7,
    ]);
  });

  it("follows the component through changes made around it, not in it", async () => {
    const code = loader("  return <p>ok</p>;");
    const target = shown("p", { children: "ok" });
    expect((await after(code, "<p>", target, `// one\n// two\n${code}`))?.element?.line).toBe(4);
    const edited = code.replace("return", "if (props.x) return null;\n  return");
    expect((await after(code, "<p>", target, edited))?.element).toEqual(FILE_ALONE);
  });

  it("shows the component's use when React does not tell which child it is", async () => {
    const first = { ...heading, render: "first" as const };
    expect(await find(probe(first))).toBeNull();
    const source = await after(loader("  return <p>ok</p>;"), "<p>", {
      ...shown("p", {}),
      render: "first",
    });
    expect(source).toMatchObject({ usage: { path: "src/main.tsx" }, primary: "usage" });
    expect(source?.element).toBeUndefined();
  });
});

describe("React 18", () => {
  const source = (line: number, file = `${root}/src/App.tsx`) => ({
    source: { file, line, column: 7 },
  });

  it("reads the real line from the source map, not the one React carries", async () => {
    expect((await find(probe(node("h1", source(34), h1))))?.element).toEqual({
      path: "src/App.tsx",
      line: 4,
      column: 7,
    });
  });

  it("gives the file alone when no call carries that line", async () => {
    expect((await find(probe(node("h1", source(99), h1))))?.element).toEqual({
      path: "src/App.tsx",
      line: null,
      column: null,
    });
  });

  it("gives nothing for a path outside the project", async () => {
    expect(await find(probe(node("h1", source(34, "/etc/hosts"), h1)))).toBeNull();
    expect(await find(probe(node("h1", source(34, `${root}/../x/App.tsx`), h1)))).toBeNull();
  });
});

it("reads a tag with a regular expression in it", async () => {
  const label = `title={label.replace(/\\)/g, "").trim()}`;
  const app = APP.replace(`className="title"`, label);
  await writeFile(path.join(root, "src/App.tsx"), app);
  const call = `_jsxDEV("h1", { ${label.replace("=", ": ").replace(/[{}]/g, "")}, children: "Hello" }, void 0, false, { fileName: _jsxFileName, lineNumber: 34, columnNumber: 7 }, this)`;
  const scripts = pageScripts();
  scripts[`${ORIGIN}/src/App.tsx`] =
    `const _jsxFileName = "${root}/src/App.tsx";\n${call}` +
    inlineMap(sourceMap("App.tsx", app, [[1, 0, 3, 6]]));
  const props = { title: "x", children: "Hello" };
  const source = { file: `${root}/src/App.tsx`, line: 34, column: 7 };
  for (const from of [{ stack: stack(`${IN_APP}:2:1)`) }, { source }]) {
    expect((await find(probe(node("h1", from, props)), scripts))?.element?.line).toBe(4);
  }
});

describe("a map in its own file", () => {
  const url = `${ORIGIN}/_next/static/chunks/app.js`;
  const target = probe(node("h1", { stack: stack(`App (${url}:1:1)`) }, h1));

  it("is doubted once another file it covers has changed", async () => {
    const folder = await conversationFolder(root);
    if (!folder) throw new Error("no folder");
    const map = JSON.parse(sourceMap(`file://${root}/src/App.tsx`, APP, [[0, 0, 3, 6]]));
    map.sources.push(`file://${root}/src/Button.tsx`);
    const loadedAt = Date.now();
    await utimes(path.join(root, "src/App.tsx"), new Date(), new Date(loadedAt - 5000));
    await utimes(path.join(root, "src/Button.tsx"), new Date(), new Date(loadedAt + 5000));
    const lineFrom = async (name: string) => {
      const positions = loadedScripts(
        { [url]: "jsx()\n//# sourceMappingURL=app.js.map" },
        async () => ({ text: JSON.stringify(map), loadedAt }),
        root,
      );
      const from = { stack: stack(`${name} (${url}:1:1)`) };
      return (await elementSource({ positions, folder }, probe(node("h1", from, h1))))?.element
        ?.line;
    };
    expect(await lineFrom("App")).toBe(4); // the only such tag, in the function of the call
    expect(await lineFrom("Footer")).toBeNull();
  });

  it("gives a line only while the file is older than the page", async () => {
    const folder = await conversationFolder(root);
    if (!folder) throw new Error("no folder");
    const map = sourceMap(`file://${root}/src/App.tsx`, APP, [[0, 0, 3, 6]]);
    const loadedAt = Date.now();
    const positions = () =>
      loadedScripts({ [url]: "jsx()\n//# sourceMappingURL=app.js.map" }, async (_script, mapUrl) =>
        mapUrl === "app.js.map" ? { text: map, loadedAt } : null,
      );
    const file = path.join(root, "src/App.tsx");
    await utimes(file, new Date(), new Date(loadedAt - 5000));
    expect((await elementSource({ positions: positions(), folder }, target))?.element?.line).toBe(
      4,
    );
    await utimes(file, new Date(), new Date(loadedAt + 5000));
    expect((await elementSource({ positions: positions(), folder }, target))?.element).toEqual({
      path: "src/App.tsx",
      line: null,
      column: null,
    });
  });
});
