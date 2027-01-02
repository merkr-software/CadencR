import { describe, expect, it } from "vitest";

import { relocateLine } from "./relocate-line";

const move = (before: string, after: string, line: number) =>
  relocateLine(before.replaceAll(" ", "\n"), after.replaceAll(" ", "\n"), line);

describe("relocateLine", () => {
  it("keeps a line of a file that did not change, or changed further down", () => {
    expect(move("a b c", "a b c", 1)).toBe(1);
    expect(move("a b c", "a b x c", 1)).toBe(1);
  });

  it("follows a line pushed down or up", () => {
    expect(move("a b c", "x y a b c", 1)).toBe(3);
    expect(move("a b c d", "a d", 3)).toBe(1);
  });

  it("gives nothing for a line between two changes: it can be another element's", () => {
    expect(move("a b c", "x a b y c z", 1)).toBeNull();
  });

  it("gives nothing for a line that was edited, removed or repeated", () => {
    expect(move("a b c", "a B c", 1)).toBeNull();
    expect(move("a b c", "a c", 1)).toBeNull();
    expect(move("a b c", "x b y b z", 1)).toBeNull();
    expect(move("a b d b c", "x b d b z", 1)).toBeNull();
  });

  it("gives nothing when the line could be the one above or the one below", () => {
    // <Card on two lines, then another one written above it.
    const before = "<ul> <Card title=One /> </ul>";
    const after = "<ul> <Card title=Zero /> <Card title=One /> </ul>";
    expect(move(before, after, 1)).toBeNull();
    expect(move(before, after, 2)).toBe(5);
    expect(move("a b b c", "a b c", 1)).toBeNull();
    expect(move("a b b c", "a b c", 2)).toBeNull();
  });

  it("wants all the lines of a tag to be the same", () => {
    const count = (before: string, after: string) =>
      relocateLine(before.replaceAll(" ", "\n"), after.replaceAll(" ", "\n"), 1, 3);
    expect(count("x <Card title=One /> end", "x <Card title=One /> y")).toBe(1);
    expect(count("x <Card title=One /> end", "x <Card title=Zero /> y")).toBeNull();
  });

  it("gives nothing for a line the file never had", () => {
    expect(move("a b", "a b", 2)).toBeNull();
    expect(move("a b", "a b", -1)).toBeNull();
  });

  it("does not see a difference in line endings", () => {
    expect(relocateLine("a\r\nb\r\nc", "x\na\nb\nc", 1)).toBe(2);
  });
});
