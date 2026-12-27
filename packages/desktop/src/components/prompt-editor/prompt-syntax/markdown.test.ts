import { describe, expect, it } from "vitest";
import type { PromptFence } from "./code";
import { classifyPromptLine, promptLineSpans, type PromptLine } from "./markdown";
import { PROMPT_REFERENCE_ATOM } from "./types";

/** `text` of a line with its styled spans written as `<styles|text>`. */
function spell(text: string, fence: PromptFence | null = null): string {
  const spans = promptLineSpans(text, classifyPromptLine(text, fence));
  expect(spans.map((span) => span.text).join("")).toBe(text);
  return spans
    .map(({ text: part, styles }) => (styles.length ? `<${styles.join("+")}|${part}>` : part))
    .join("");
}

function classifyAll(text: string): PromptLine[] {
  let fence: PromptFence | null = null;
  return text.split("\n").map((line) => {
    const classified = classifyPromptLine(line, fence);
    fence = classified.fence;
    return classified;
  });
}

describe("classifyPromptLine", () => {
  it.each<[string, Partial<PromptLine>]>([
    ["plain", { kind: "text", prefixLength: 0 }],
    ["## Plan", { kind: "heading", level: 2, prefixLength: 3 }],
    ["#hashtag", { kind: "text" }],
    ["####### seven", { kind: "text" }],
    ["# ", { kind: "text" }],
    ["- item", { kind: "list", ordered: false, checked: null, prefixLength: 2 }],
    ["  * nested", { kind: "list", prefixLength: 4 }],
    ["12. item", { kind: "list", ordered: true, prefixLength: 4 }],
    ["1) item", { kind: "list", ordered: true }],
    ["- [ ] todo", { kind: "list", checked: false, prefixLength: 6 }],
    ["- [x] done", { kind: "list", checked: true }],
    ["- [x](https://a.b) link", { kind: "list", checked: null, prefixLength: 2 }],
    ["-5 degrees", { kind: "text" }],
    ["2026. Then", { kind: "list" }],
    ["**bold** start", { kind: "text" }],
    ["> quote", { kind: "quote", prefixLength: 2 }],
    ["> > deeper", { kind: "quote", prefixLength: 4 }],
  ])("reads %j", (text, expected) => {
    expect(classifyPromptLine(text, null)).toMatchObject(expected);
  });

  it("carries a fence to the line that closes it", () => {
    const kinds = classifyAll("a\n````ts title\n```\n# x\n~~~~\n`````  \nb");
    expect(kinds.map((line) => line.kind)).toEqual([
      "text",
      "fence-open",
      "fence",
      "fence",
      "fence",
      "fence-close",
      "text",
    ]);
    expect(kinds[1]).toMatchObject({ language: "ts", prefixLength: 4 });
    expect(classifyAll("~~~py\nx\n~~~").map((line) => line.kind)).toEqual([
      "fence-open",
      "fence",
      "fence-close",
    ]);
    expect(classifyAll("```a```\nb").map((line) => line.kind)).toEqual(["text", "text"]);
  });
});

describe("promptLineSpans", () => {
  it.each([
    ["a **bold** b", "a <mark|**><strong|bold><mark|**> b"],
    ["an *it* and _it_", "an <mark|*><em|it><mark|*> and <mark|_><em|it><mark|_>"],
    ["***both***", "<mark|*><mark+em|**><strong+em|both><mark+em|**><mark|*>"],
    ["**a *b***", "<mark|**><strong|a ><mark+strong|*><strong+em|b><mark+strong|*><mark|**>"],
    ["~~gone~~ ~5", "<mark|~~><strike|gone><mark|~~> ~5"],
    [
      "`a*b*` ``c ` d``",
      "<mark+code|`><code|a*b*><mark+code|`> <mark+code|``><code|c ` d><mark+code|``>",
    ],
    ["## Plan **x**", "<mark|## >Plan <mark|**><strong|x><mark|**>"],
    ["- [x] _done_", "<bullet|- [x] ><mark|_><em|done><mark|_>"],
    ["> said", "<mark|> >said"],
    [
      "[docs](https://a.b/c_d_e) ok",
      "<mark|[><link|docs><mark|](><mark+url|https://a.b/c_d_e><mark|)> ok",
    ],
    ["see https://a.b/x_y_(z).", "see <link|https://a.b/x_y_(z)>."],
    ["**https://a.b**", "<mark|**><strong+link|https://a.b><mark|**>"],
    ["これは**重要**です", "これは<mark|**><strong|重要><mark|**>です"],
    ["```ts", "<mark|```><lang|ts>"],
  ])("styles %j", (text, expected) => {
    expect(spell(text)).toBe(expected);
  });

  it.each([
    "snake_case_name and _private_name",
    "2*3*4",
    "a * b * c",
    "__init__.py and __init__ and __init__()",
    "src/**/*.ts and *.tsx, foo.*",
    "def f(*args, **kwargs)",
    "\\*not\\* \\`code\\`",
    "** a ** and ****",
    "**unclosed and _unclosed",
    "arr[0](x)",
    "#hashtag 5 > 3",
    "foo**bar**baz",
  ])("leaves %j plain", (text) => {
    expect(spell(text)).toBe(text);
  });

  it("never styles a reference, written or standing as an atom", () => {
    expect(spell("**see @src/__init__.py now**")).toBe(
      "<mark|**><strong|see ><reference|@src/__init__.py><strong| now><mark|**>",
    );
    expect(spell("[@@p / *t* `x](cadencr-conversation:feature/1) `y`")).toBe(
      "<reference|[@@p / *t* `x](cadencr-conversation:feature/1)> <mark+code|`><code|y><mark+code|`>",
    );
    const atom = PROMPT_REFERENCE_ATOM;
    expect(spell(`**a${atom}${atom}**`)).toBe(
      `<mark|**><strong|a><reference|${atom}><reference|${atom}><mark|**>`,
    );
    expect(spell(`x ${atom} y`, { marker: "`", length: 3 })).toBe(`x <reference|${atom}> y`);
  });

  it("concatenates to exactly the line, for any line", () => {
    const pieces = [
      ..."*_~`[]()<>#-+!\\\"'.:/@$ \t",
      "**",
      "__",
      "~~",
      "```",
      "~~~",
      "](",
      "word",
      "é漢😀",
      "https://a.b/c",
      "@src/a.ts",
      '@"a b.ts"',
      "[@@p / t](cadencr-conversation:feature/9)",
      "- [ ] ",
      "1. ",
      "> ",
      "# ",
      PROMPT_REFERENCE_ATOM,
      "\r",
    ];
    // A fixed linear congruential generator: a failure names a line that replays.
    let seed = 20_261_220;
    const random = (limit: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * limit);
    };
    const fences: (PromptFence | null)[] = [null, null, null, { marker: "`", length: 3 }];
    for (let round = 0; round < 20_000; round++) {
      const line = Array.from({ length: random(14) }, () => pieces[random(pieces.length)]).join("");
      const spans = promptLineSpans(line, classifyPromptLine(line, fences[random(fences.length)]));
      expect(spans.map((span) => span.text).join(""), JSON.stringify(line)).toBe(line);
      expect(spans.every((span) => span.text !== "")).toBe(true);
      const atoms = spans.filter((span) => span.text === PROMPT_REFERENCE_ATOM);
      expect(atoms, JSON.stringify(line)).toHaveLength(
        line.split(PROMPT_REFERENCE_ATOM).length - 1,
      );
      expect(atoms.every(({ styles }) => styles.join() === "reference")).toBe(true);
    }
  });

  it.each([
    ["a base64 line", "iVBORw0KGgo+/A9".repeat(14_000)],
    ["openers then closers", "*a ".repeat(33_000) + "a* ".repeat(33_000)],
    ["openers nothing closes", "_a b* ".repeat(33_000)],
    ["mixed openers", "**a _b ~~c ".repeat(18_000) + "a*"],
    ["single marks", "*".repeat(200_000)],
    ["open brackets", "[".repeat(200_000)],
    ["open links", "[a](".repeat(50_000)],
    ["open titles", '[a](b "c'.repeat(25_000)],
    ["spaced link", `[a](b${" ".repeat(200_000)}`],
    ["nested targets", `[a](${"(x)".repeat(66_000)}`],
    ["addresses", "https://a".repeat(22_000)],
    ["backticks", "`a ``".repeat(40_000)],
    ["blanks", " ".repeat(200_000)],
    ["quotes", ">".repeat(200_000)],
    ["atoms", PROMPT_REFERENCE_ATOM.repeat(50_000)],
  ])("stays linear on %s", (_, text) => {
    const started = performance.now();
    promptLineSpans(text, classifyPromptLine(text, null));
    expect(performance.now() - started).toBeLessThan(500);
  });
});
