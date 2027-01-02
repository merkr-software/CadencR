import { describe, expect, it } from "vitest";

import { possibleTags, readJsxFile, tagFits } from "./jsx-tag";

const readJsxTags = (code: string) => readJsxFile(code)?.tags ?? null;

const props = (list: Record<string, string | null>, complete = true) => ({
  complete,
  list: Object.entries(list),
});

describe("readJsxTags", () => {
  it("tells where each tag is, what it writes and what it is written in", () => {
    const tags = readJsxTags(`const Page = memo(function Inner() {
  return (
    <Card icon={<Icon />} {...rest} title="One">
      <p>{list.map((x) => <b key={x} />)}</p>
    </Card>
  );
});`);
    expect(tags).toMatchObject([
      {
        name: "Card",
        line: 2,
        column: 4,
        lines: 1,
        afterSpread: 1,
        spread: true,
        kind: "variable",
      },
      { name: "Icon", within: { name: "Inner", line: 0, lines: 7 } },
      { name: "p", line: 3, kind: "plain", scopes: ["Page", "Inner"] },
      { name: "b", within: { name: "", line: 3, lines: 1 } },
    ]);
  });

  it("gives nothing for a file it cannot read", () => {
    expect(readJsxTags("# Title\n\n<b>mdx</b> {")).toBeNull();
    expect(readJsxTags(" ".repeat(600_001))).toBeNull();
  });
});

describe("tagFits", () => {
  const fits = (code: string, name: string, given: ReturnType<typeof props>) =>
    (readJsxTags(code) ?? []).map((tag) => tagFits(tag, name, given));

  it("wants the same name, and every attribute written", () => {
    expect(fits(`<p id="a" key="k" title={t} />`, "p", props({ id: "a", title: null }))).toEqual([
      true,
    ]);
    expect(fits(`<p id="a" />`, "b", props({ id: "a" }))).toEqual([false]);
    expect(fits(`<p id="a" />`, "p", props({ id: "b" }))).toEqual([false]);
    expect(fits(`<p id="a" />`, "p", props({}))).toEqual([false]);
    expect(fits(`<p id="a" />`, "p", props({}, false))).toEqual([true]);
  });

  it("does not hold a tag to a value that can have been replaced", () => {
    expect(fits(`<p id="a" {...rest} />`, "p", props({ id: "b" }))).toEqual([true]);
    expect(fits(`<p {...rest} id="a" />`, "p", props({ id: "b" }))).toEqual([false]);
    expect(fits(`<p className="a b" />`, "p", props({ className: "jsx-1 a b" }))).toEqual([true]);
    expect(fits(`<p className="a b" />`, "p", props({ className: "a" }))).toEqual([false]);
    expect(fits(`<p id="a &amp; b" />`, "p", props({ id: "a & b" }))).toEqual([true]);
  });
});

describe("possibleTags", () => {
  const code = `import Other, { Title } from "./other";
function Page() {}
const Row = memo(View);
const list = (Tag) => [<Page />, <Row />, <Other />, <Tag />, <Title.Big />, <h1 />, <h2 />];
const one = ({ as: Title = "h1" }) => null;`;
  const names = (name: string) =>
    possibleTags(readJsxFile(code)?.tags ?? [], name).map((tag) => tag.name);

  it("keeps a name bound in a function among those that can give any tag", () => {
    expect(names("h1")).toEqual(["Tag", "Title.Big", "h1"]);
  });

  it("keeps a wrapped or imported component, which React can know by another name", () => {
    expect(names("Page")).toEqual(["Page", "Row", "Other", "Tag", "Title.Big"]);
    expect(names("Other")).toEqual(["Row", "Other", "Tag", "Title.Big"]);
  });

  it("keeps every component when none has the name React tells", () => {
    expect(names("Renamed")).toEqual(["Page", "Row", "Other", "Tag", "Title.Big"]);
  });
});
