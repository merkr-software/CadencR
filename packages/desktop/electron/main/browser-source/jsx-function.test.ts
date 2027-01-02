import { describe, expect, it } from "vitest";

import { readJsxFile } from "./jsx-tag";

const functions = (code: string) => readJsxFile(code)?.functions ?? [];
const results = (body: string, index = 0) =>
  functions(`function App(props) { ${body} }`)[0]
    ?.results(index)
    ?.map(({ name }) => name) ?? null;

describe("what a function of a JSX file is called", () => {
  it("is the name a stack trace gives it", () => {
    const code = `
      function App() {}
      const Row = () => null;
      const Memo = memo(() => null);
      const Named = memo(function Inner() {});
      class Page extends Component { render() { return null; } }
      const page = { Cell: () => null };`;
    expect(functions(code).map(({ name }) => name)).toEqual(
      ["App", "Row", "", "Inner", "Page.render", "Cell"], // memo's own function has no name
    );
  });
});

describe("what a function can return", () => {
  it("is every tag of its conditions, and nothing for what is no element", () => {
    expect(results("if (a) return null; return b ? <p /> : c && <i />;")).toEqual(["p", "i"]);
    expect(results("return (<p /> as ReactNode)!;")).toEqual(["p"]);
    expect(results("return 'text';")).toEqual([]);
    expect(results("const draw = () => <b />; return <p>{draw()}</p>;")).toEqual(["p"]);
  });

  it("is not known when it can come from elsewhere", () => {
    for (const given of ["props.children", "draw()", "content", "a || <p />", "[<p />]"])
      expect(results(`return ${given};`)).toBeNull();
    expect(results("return <>{props.children}</>;")).toBeNull();
    expect(results("return <>{...list}</>;")).toBeNull();
    expect(functions("function* App() { return <p />; }")[0].results(0)).toBeNull();
  });

  it("counts the children of a fragment as React does", () => {
    const body = `return <>
      {/* a comment */}
      <p /> text
      {a ? <i /> : <b />}
      {list.map(draw)}
      <><u /></>
    </>;`;
    const at = [0, 1, 2, 3, 4, 5].map((index) => results(body, index));
    expect(at).toEqual([["p"], [], ["i", "b"], null, [], []]);
    expect(results("return <Fragment><p /><i /></Fragment>;", 1)).toEqual(["i"]);
    expect(results("return <Fragment children={<p />} />;")).toBeNull();
    expect(results("return <>\n  &#32;\n  <p /></>;")).toBeNull(); // kept by some compilers only
    const renamed = `import { Fragment as F } from "react"; const A = () => <F><p /><i /></F>;`;
    expect(functions(renamed)[0].results(1)).toMatchObject([{ name: "i" }]);
    const space = `import * as R from "react"; const A = () => <R.Fragment><p /><i /></R.Fragment>;`;
    expect(functions(space)[0].results(1)).toMatchObject([{ name: "i" }]);
    expect(results("return <Fragment key={k}><p /><i /></Fragment>;", 1)).toEqual([]);
  });
});
