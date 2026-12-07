import { describe, expect, it } from "vitest";
import { parsePartialJson } from "@/lib/generative-ui/partial-json";
import { parseUiSpec, type ParsedUiSpec } from "@/lib/generative-ui/spec-parse";

const SPEC = {
  root: "main",
  state: { choice: "a" },
  elements: {
    main: { type: "Card", props: { title: "Pick" }, children: ["a", "send"] },
    a: { type: "Text", props: { text: "hello" }, children: [] },
    send: {
      type: "Button",
      props: { label: "Send" },
      on: { press: { action: "submit", params: { button: "go" } } },
      children: [],
    },
  },
};

function ok(parsed: ParsedUiSpec) {
  if (parsed.status !== "ok") throw new Error(`expected ok, got ${JSON.stringify(parsed)}`);
  return parsed;
}

describe("parsePartialJson", () => {
  it("parses a complete document", () => {
    expect(parsePartialJson('{"a":[1,2,{"b":"c"}]}')).toEqual({ a: [1, 2, { b: "c" }] });
  });

  it("drops the unfinished tail and closes open containers", () => {
    expect(parsePartialJson('{"a":1,"b":"hal')).toEqual({ a: 1 });
    expect(parsePartialJson('{"a":1,"b"')).toEqual({ a: 1 });
    expect(parsePartialJson('{"a":1,"b":')).toEqual({ a: 1 });
    expect(parsePartialJson('{"a":[1,2')).toEqual({ a: [1] });
    expect(parsePartialJson('{"a":{"b":"x"},"c":tr')).toEqual({ a: { b: "x" } });
  });

  it("keeps escaped quotes inside strings", () => {
    expect(parsePartialJson('{"a":"say \\"hi\\"","b":')).toEqual({ a: 'say "hi"' });
  });

  it("returns undefined before any value and on malformed input", () => {
    expect(parsePartialJson("")).toBeUndefined();
    expect(parsePartialJson('  "unterminated')).toBeUndefined();
    // A mismatched bracket ends the readable prefix before the unterminated value.
    expect(parsePartialJson('{"a":1]')).toEqual({});
  });
});

describe("parseUiSpec", () => {
  it("reads a full JSON spec", () => {
    const parsed = ok(parseUiSpec(JSON.stringify(SPEC), false));
    expect(parsed.spec.root).toBe("main");
    expect(parsed.spec.state).toEqual({ choice: "a" });
    expect(parsed.spec.elements.send.on).toEqual({
      press: { action: "submit", params: { button: "go" } },
    });
    expect(parsed.issues).toEqual([]);
  });

  it("reads a JSONL patch stream", () => {
    const lines = [
      '{"op":"add","path":"/root","value":"main"}',
      '{"op":"add","path":"/elements/main","value":{"type":"Text","props":{"text":"hi"},"children":[]}}',
      '{"op":"add","path":"/state/count","value":3}',
    ].join("\n");
    const parsed = ok(parseUiSpec(lines, false));
    expect(parsed.spec.elements.main.props).toEqual({ text: "hi" });
    expect(parsed.spec.state).toEqual({ count: 3 });
  });

  it("renders the readable prefix of a spec still being written", () => {
    const source = JSON.stringify(SPEC);
    const cut = source.slice(0, source.indexOf('"send"', source.indexOf('"a":{')) - 1);
    const parsed = ok(parseUiSpec(cut, true));
    expect(Object.keys(parsed.spec.elements)).toEqual(["main", "a"]);
    // Children that may still arrive are kept while streaming.
    expect(parsed.spec.elements.main.children).toEqual(["a", "send"]);
  });

  it("waits for the last patch line while streaming", () => {
    const lines = '{"op":"add","path":"/root","value":"main"}\n{"op":"add","path":"/elements/ma';
    expect(parseUiSpec(lines, true).status).toBe("empty");
  });

  it("is empty until the root arrives, an error once settled", () => {
    expect(parseUiSpec('{"elements":{', true)).toEqual({ status: "empty" });
    expect(parseUiSpec("{}", false).status).toBe("error");
    expect(parseUiSpec("not json", false)).toMatchObject({ status: "error" });
    expect(parseUiSpec("   ", false)).toEqual({ status: "empty" });
  });

  it("refuses a settled spec whose root element is missing", () => {
    const parsed = parseUiSpec('{"root":"x","elements":{}}', false);
    expect(parsed).toMatchObject({ status: "error" });
  });

  it("drops actions outside the allowlist, confirms and navigation", () => {
    const spec = {
      root: "b",
      elements: {
        b: {
          type: "Button",
          props: { label: "x" },
          on: {
            press: [
              { action: "fetchData", params: { url: "https://example.com" } },
              {
                action: "openFile",
                params: { path: "a.ts" },
                confirm: { title: "t", message: "m" },
                onSuccess: { navigate: "/settings" },
                onError: { action: "submit", params: { button: "chained" } },
              },
            ],
          },
          children: [],
        },
      },
    };
    const parsed = ok(parseUiSpec(JSON.stringify(spec), false));
    expect(parsed.spec.elements.b.on).toEqual({
      press: { action: "openFile", params: { path: "a.ts" } },
    });
    expect(parsed.issues.length).toBeGreaterThanOrEqual(2);
  });

  it("only lets watchers change the widget's own state", () => {
    const spec = {
      root: "i",
      elements: {
        i: {
          type: "Input",
          props: { value: { $bindState: "/q" } },
          watch: {
            "/q": [
              { action: "submit", params: { button: "typed" } },
              { action: "setState", params: { statePath: "/seen", value: true } },
            ],
            "/__proto__/x": { action: "setState", params: { statePath: "/y", value: 1 } },
          },
          children: [],
        },
      },
    };
    const parsed = ok(parseUiSpec(JSON.stringify(spec), false));
    expect(parsed.spec.elements.i.watch).toEqual({
      "/q": { action: "setState", params: { statePath: "/seen", value: true } },
    });
  });

  it("lifts on / visible out of props", () => {
    const spec = {
      root: "b",
      elements: {
        b: {
          type: "Button",
          props: {
            label: "x",
            on: { press: { action: "copy", params: { text: "t" } } },
            visible: false,
          },
          children: [],
        },
      },
    };
    const element = ok(parseUiSpec(JSON.stringify(spec), false)).spec.elements.b;
    expect(element.props).toEqual({ label: "x" });
    expect(element.visible).toBe(false);
    expect(element.on).toEqual({ press: { action: "copy", params: { text: "t" } } });
  });

  it("breaks cycles and prunes children that never arrived", () => {
    const spec = {
      root: "a",
      elements: {
        a: { type: "Stack", props: {}, children: ["b", "ghost"] },
        b: { type: "Stack", props: {}, children: ["a", "b"] },
      },
    };
    const parsed = ok(parseUiSpec(JSON.stringify(spec), false));
    expect(parsed.spec.elements.a.children).toEqual(["b"]);
    expect(parsed.spec.elements.b.children).toEqual([]);
  });

  it("never builds objects from prototype keys", () => {
    const source =
      '{"root":"a","state":{"__proto__":{"polluted":true},"ok":1},"elements":{"a":{"type":"Text","props":{"text":"x","__proto__":{"evil":1}},"children":[]}}}';
    const parsed = ok(parseUiSpec(source, false));
    expect(parsed.spec.state).toEqual({ ok: 1 });
    expect(Object.getPrototypeOf(parsed.spec.state)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("refuses patches that target a prototype", () => {
    const lines = [
      '{"op":"add","path":"/root","value":"a"}',
      '{"op":"add","path":"/constructor/prototype/polluted","value":true}',
      '{"op":"add","path":"/elements/a","value":{"type":"Text","props":{"text":"x"},"children":[]}}',
    ].join("\n");
    const parsed = ok(parseUiSpec(lines, false));
    expect(parsed.issues).toContain("Line 2 targets a forbidden path.");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("reports a patch whose pointer is not a string instead of throwing", () => {
    const lines = [
      '{"op":"add","path":"/root","value":"a"}',
      '{"op":"add","path":5,"value":true}',
      '{"op":"move","path":"/x","from":["a"]}',
      '{"op":"add","path":"/elements/a","value":{"type":"Text","props":{"text":"x"},"children":[]}}',
    ].join("\n");
    const parsed = ok(parseUiSpec(lines, false));
    expect(parsed.issues).toContain("Line 2 is not a JSON patch.");
    expect(parsed.issues).toContain("Line 3 is not a JSON patch.");
    expect(Object.keys(parsed.spec.elements)).toEqual(["a"]);
  });

  it("never resolves a child to something every object inherits", () => {
    // Streaming keeps children still to come: one named `toString` must not
    // find Object.prototype.toString when json-render looks it up.
    const source = JSON.stringify({
      root: "main",
      elements: { main: { type: "Stack", props: {}, children: ["toString", "valueOf"] } },
    });
    const parsed = ok(parseUiSpec(source, true));
    expect(parsed.spec.elements.main.children).toEqual(["toString", "valueOf"]);
    expect(parsed.spec.elements.toString).toBeUndefined();
    expect(parsed.spec.elements.valueOf).toBeUndefined();
  });

  it("ignores a repeat key every item inherits", () => {
    const source = JSON.stringify({
      root: "list",
      state: { rows: [{ id: "a" }, { id: "b" }] },
      elements: {
        list: {
          type: "Stack",
          props: {},
          repeat: { statePath: "/rows", key: "constructor" },
          children: ["row"],
        },
        row: { type: "Text", props: { text: { $item: "id" } }, children: [] },
      },
    });
    const parsed = ok(parseUiSpec(source, false));
    expect(parsed.spec.elements.list.repeat).toEqual({ statePath: "/rows", key: undefined });
    expect(parsed.issues).toContain(
      'Ignored the repeat key "constructor": every item inherits it.',
    );
    expect(parseUiSpec(source.replace('"constructor"', '"id"'), false)).toMatchObject({
      status: "ok",
      issues: [],
    });
  });

  it("bounds the element count", () => {
    const elements: Record<string, unknown> = {
      root: { type: "Stack", props: {}, children: Array.from({ length: 400 }, (_, i) => `e${i}`) },
    };
    for (let i = 0; i < 400; i++) elements[`e${i}`] = { type: "Text", props: { text: `${i}` } };
    const parsed = ok(parseUiSpec(JSON.stringify({ root: "root", elements }), false));
    expect(Object.keys(parsed.spec.elements).length).toBeLessThanOrEqual(300);
    expect(parsed.issues.some((issue) => issue.includes("first 300"))).toBe(true);
  });

  it("rejects cyclic copy and move patches without hanging", () => {
    const source = [
      '{"op":"add","path":"/root","value":"main"}',
      '{"op":"add","path":"/elements/main","value":{"type":"Text","props":{"text":"hi"}}}',
      '{"op":"add","path":"/state/a","value":{}}',
      '{"op":"copy","from":"/state/a","path":"/state/a/x"}',
      '{"op":"copy","from":"/state/a","path":"/state/a/y"}',
      '{"op":"move","from":"/state/a","path":"/state/a/z"}',
    ].join("\n");
    const parsed = ok(parseUiSpec(source, false));
    expect(parsed.spec.state).toEqual({ a: {} });
    expect(parsed.issues.filter((issue) => issue.includes("descendant"))).toHaveLength(3);
  });

  it("bounds exponential copy-chain amplification in patch streams", () => {
    const lines = [
      '{"op":"add","path":"/root","value":"main"}',
      '{"op":"add","path":"/elements/main","value":{"type":"Text","props":{"text":"hi"}}}',
      '{"op":"add","path":"/state/a0","value":["x","y"]}',
    ];
    for (let i = 0; i < 25; i++) {
      lines.push(`{"op":"add","path":"/state/a${i + 1}","value":[]}`);
      lines.push(`{"op":"copy","from":"/state/a${i}","path":"/state/a${i + 1}/0"}`);
      lines.push(`{"op":"copy","from":"/state/a${i}","path":"/state/a${i + 1}/1"}`);
    }
    const start = performance.now();
    const parsed = ok(parseUiSpec(lines.join("\n"), false));
    expect(performance.now() - start).toBeLessThan(1_000);
    expect(parsed.spec.root).toBe("main");
  });
});
