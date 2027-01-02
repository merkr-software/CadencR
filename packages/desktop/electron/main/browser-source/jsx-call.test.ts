import { expect, it } from "vitest";

import { findJsxCall } from "./jsx-call";

const at = (line: number) => `{ fileName: f, lineNumber: ${line}, columnNumber: 5 }`;

it("finds the call around another one, whatever is written in it", () => {
  const inner = `_jsxDEV("b", { title: ")", on: () => a / b, match: /["')]/g }, void 0, false, ${at(2)}, this)`;
  const code = `/* jsxDEV( */ const t = \`\${x(")")}\`;\n(0, r.jsxDEV)("p", { children: ${inner} }, void 0, false, ${at(1)}, this)`;
  expect(findJsxCall(code, 2, 5)).toBe(code.indexOf("_jsxDEV"));
  expect(findJsxCall(code, 1, 5)).toBe(code.indexOf("jsxDEV)"));
  expect(findJsxCall(code, 3, 5)).toBeNull();
  expect(findJsxCall(`${code};${code}`, 1, 5)).toBeNull();
});

it("stays quick on a script made to slow it down", () => {
  const started = performance.now();
  for (const piece of ["jsxDEV(", "jsxDEV(/*", "jsxDEV(/[", "jsxDEV(`${", 'jsxDEV("', "((/[("]) {
    expect(findJsxCall(`${piece.repeat(100_000)} ((( ${at(1)})`, 1, 5)).toBeNull();
  }
  expect(performance.now() - started).toBeLessThan(5000);
});
