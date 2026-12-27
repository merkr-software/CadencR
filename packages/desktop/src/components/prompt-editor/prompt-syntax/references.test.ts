import { describe, expect, it, vi } from "vitest";
import { KNOWN_EXTENSIONS } from "../file-reference-extensions";
import { parsePromptReferences, serializePromptReference } from "./references";
import type { PromptReference } from "./types";

function read(text: string, options?: Parameters<typeof parsePromptReferences>[1]): string[] {
  const matches = parsePromptReferences(text, options);
  let end = 0;
  for (const match of matches) {
    expect(match.raw).toBe(text.slice(match.start, match.end));
    expect(match.start).toBeGreaterThanOrEqual(end);
    end = match.end;
  }
  return matches.map((match) => match.raw);
}

function fileIn(text: string): PromptReference | undefined {
  return parsePromptReferences(text)[0]?.reference;
}

describe("file references", () => {
  it("reads files and folders after a blank, a bracket or a quote", () => {
    expect(
      read(
        "@README.md and @src/a.ts\n(@src/b.tsx) \"@src/c.rs\" '@d.py' [@e.css] @src/composer/ @.env.local @Makefile @docker/Dockerfile",
      ),
    ).toEqual([
      "@README.md",
      "@src/a.ts",
      "@src/b.tsx",
      "@src/c.rs",
      "@d.py",
      "@e.css",
      "@src/composer/",
      "@.env.local",
      "@Makefile",
      "@docker/Dockerfile",
    ]);
    expect(fileIn("@src/composer/")).toEqual({ kind: "file", path: "src/composer/", isDir: true });
  });

  it("leaves packages, people, components, decorators and emails as text", () => {
    for (const text of [
      "@cadencr/desktop",
      "@acme/service and @acme/log",
      "@someone, @Component",
      "@desktop",
      "dev@team.rs",
      "patches/pkg@1.0.patch",
      "@types/node",
      "@@Fix",
      "@@foo.ts",
      "@",
      "@/",
      "@..",
    ]) {
      expect(read(text), text).toEqual([]);
    }
  });

  it("keeps sentence punctuation out of the path", () => {
    expect(
      read("see @src/a.ts. Then @b.ts, @c/d/; @e.ts? (like @f.ts)! **@g.ts and @h.ts**"),
    ).toEqual(["@src/a.ts", "@b.ts", "@c/d/", "@e.ts", "@f.ts", "@h.ts"]);
    expect(read("@a.ts's and @b.ts’s")).toEqual(["@a.ts", "@b.ts"]);
    expect(read("@a.ts,@b.ts")).toEqual(["@a.ts"]);
  });

  it("keeps brackets that belong to the path", () => {
    expect(read("(@app/(group)/[id]/page.tsx)")).toEqual(["@app/(group)/[id]/page.tsx"]);
  });

  it.each([
    ["@src/a.ts:12", 12, undefined],
    ["@src/a.ts:12:3", 12, 3],
    ["@src/a.ts#L12", 12, undefined],
    ["@src/a.ts:12-20", 12, undefined],
    ['@"src/a b.ts":12', 12, undefined],
    ['@"src/a b.ts#L12"', 12, undefined],
  ])("reads the position of %s", (text, line, col) => {
    const [match] = parsePromptReferences(`${text}.`);
    expect(match.raw).toBe(text);
    expect(match.reference).toMatchObject({ line });
    expect(match.reference).toHaveProperty("path", text.includes(" ") ? "src/a b.ts" : "src/a.ts");
    expect(match.reference.kind === "file" && match.reference.col).toBe(col);
  });

  it("quotes only the paths that hold whitespace, and reads them back", () => {
    const paths = [
      "src/a.ts",
      "src/a b.ts",
      "My Docs/",
      "app/[id]/(x)/page.tsx",
      "a,b.ts",
      "~/notes/été 2026.md",
      "@types/global.d.ts",
      "Screenshot 2026-12-20 at 10.00.00\u202fAM.png",
    ];
    for (const path of paths) {
      const reference: PromptReference = { kind: "file", path, isDir: path.endsWith("/") };
      const text = serializePromptReference(reference);
      expect(text).toBe(/\s/.test(path) ? `@"${path}"` : `@${path}`);
      expect(fileIn(`see ${text} now`), path).toEqual(reference);
    }
  });

  it("writes a line the way Claude Code reads it", () => {
    const file = { kind: "file", path: "a.ts", isDir: false } as const;
    expect(serializePromptReference({ ...file, line: 4 })).toBe("@a.ts#L4");
    expect(serializePromptReference({ ...file, line: 4, col: 2 })).toBe("@a.ts:4:2");
    expect(serializePromptReference({ ...file, path: "a b.ts", line: 4 })).toBe('@"a b.ts#L4"');
  });

  it("reads every known extension", () => {
    for (const extension of KNOWN_EXTENSIONS) {
      expect(read(`@src/x.${extension}`)).toEqual([`@src/x.${extension}`]);
    }
  });
});

describe("conversation references", () => {
  const fix = "[@@qa / Fix `it` @a.ts](cadencr-conversation:feature/12)";

  it("reads the label as written and nothing inside it", () => {
    expect(parsePromptReferences(`Compare ${fix} and ${fix}.`).map((m) => m.reference)).toEqual([
      { kind: "conversation", featureId: 12, label: "qa / Fix `it` @a.ts" },
      { kind: "conversation", featureId: 12, label: "qa / Fix `it` @a.ts" },
    ]);
  });

  it("does not let a backtick in a title swallow the next reference", () => {
    const odd = "[@@qa / a ` b](cadencr-conversation:feature/3)";
    expect(read(`${odd} then ${odd} @a.ts`)).toEqual([odd, odd, "@a.ts"]);
  });

  it("keeps the wire format", () => {
    const text = "[@@qa / Fix](cadencr-conversation:feature/12)";
    expect(serializePromptReference(parsePromptReferences(text)[0].reference)).toBe(text);
  });
});

describe("command references", () => {
  it("only trusts the very start of the prompt without a command list", () => {
    expect(read("/ping now /ping")).toEqual(["/ping"]);
    expect(read("/cadencr:review the diff")).toEqual(["/cadencr:review"]);
    expect(read("/skill-creator:skill-creator")).toEqual(["/skill-creator:skill-creator"]);
    for (const text of [
      " /ping",
      "run /ping",
      "$ping",
      "/tmp is full",
      "/Users",
      "/tmp/a.ts",
      "/1",
    ]) {
      expect(read(text), text).toEqual([]);
    }
  });

  it("asks the composer about every candidate, with its place", () => {
    const isCommand = vi.fn((name: string) =>
      ["ping", "cadencr:review", "imagegen"].includes(name),
    );
    expect(
      read("/cadencr:review then /ping. $imagegen, $HOME /tmp a/ping\n/ping", { isCommand }),
    ).toEqual(["/cadencr:review", "/ping", "$imagegen", "/ping"]);
    expect(isCommand).toHaveBeenCalledWith("cadencr:review", "/", true);
    expect(isCommand).toHaveBeenCalledWith("imagegen", "$", false);
    expect(isCommand.mock.calls.filter(([, , atStart]: unknown[]) => atStart)).toHaveLength(1);
  });
});

describe("code", () => {
  it("reads nothing inside inline code, whatever its backticks", () => {
    expect(read("`@a.ts` ``@b.ts ` @c.ts`` @d.ts")).toEqual(["@d.ts"]);
    expect(read("`[@@p / t](cadencr-conversation:feature/1)`")).toEqual([]);
    expect(read("an open ` then @a.ts")).toEqual(["@a.ts"]);
    expect(read("escaped \\` then @a.ts and \\`")).toEqual(["@a.ts"]);
  });

  it("reads nothing inside a fenced block, and resumes after it", () => {
    expect(read("@a.ts\n````md\n```\n@b.ts\n```\n@c.ts\n````\n@d.ts")).toEqual(["@a.ts", "@d.ts"]);
    expect(read("~~~\n@a.ts\n```\n@b.ts\n~~~\n@c.ts")).toEqual(["@c.ts"]);
    expect(read("```ts\n@a.ts")).toEqual([]);
    expect(read("```inline``` @a.ts\n@b.ts")).toEqual(["@a.ts", "@b.ts"]);
    expect(read("```ts\r\n@a.ts\r\n```\r\n@b.ts\r\n")).toEqual(["@b.ts"]);
  });
});

describe("hostile input", () => {
  const isCommand = (): boolean => false;
  it.each([
    ["a base64 line", "iVBORw0KGgo+/A9".repeat(14_000)],
    ["a base64 line after @", `@${"iVBORw0KGgo+/A9".repeat(14_000)}`],
    ["@ everywhere", "@".repeat(200_000)],
    ["@ after blanks", " @".repeat(100_000)],
    ["@ after brackets", "(@".repeat(100_000)],
    ["@ lists", " @a,@b;@c".repeat(22_000)],
    ["closing brackets", `@${")".repeat(200_000)}`],
    ["open quotes", ' @"a b'.repeat(33_000)],
    ["open conversations", "[@@a".repeat(50_000)],
    ["closed labels", "[@@a](cadencr-conversation:feature/".repeat(6_000)],
    [
      "backticks of every length",
      Array.from({ length: 600 }, (_, i) => "`".repeat(i + 1)).join(" "),
    ],
    ["lone backticks", "` `` ".repeat(40_000)],
    ["backslashes", "\\".repeat(200_000)],
    ["digits", `@a.ts${":1".repeat(100_000)}x`],
    ["slashes", " /".repeat(100_000)],
    ["one long command", `/${"a:".repeat(100_000)}!`],
    ["open fences", "```\n~~~\n".repeat(25_000)],
  ])("stays linear on %s", (_, text) => {
    const started = performance.now();
    parsePromptReferences(text);
    parsePromptReferences(text, { isCommand });
    expect(performance.now() - started).toBeLessThan(500);
  });
});
