import { expect, it } from "vitest";

import { file, finding, thread } from "@/testing/fixtures";
import { notesByFile } from "./anchors";
import { byFolder, stopsOf } from "./stops";
import { nextOf } from "./useStops";

const other = { ...file, path: "test/pay.ts" };

it("walks through what is left to read, from top to bottom", () => {
  const notes = notesByFile(
    [
      thread({ line: 4 }),
      thread({ id: "T2", line: 1, resolved: true }),
      thread({ id: "T3", path: other.path }),
    ],
    [{ ...finding(), text: "retry(pay);", settling: false }],
    [],
  );
  expect(
    stopsOf([file.path, other.path], notes).map(({ path, line }) => `${path}:${line}`),
  ).toEqual(["src/pay.ts:2", "src/pay.ts:4", "test/pay.ts:2"]);
});

it("goes on from the one that was just settled", () => {
  // The first of three was read, then dismissed: the next one took its place.
  expect(nextOf(1, -1, 0, 2)).toBe(0);
  expect(nextOf(-1, -1, 1, 2)).toBe(0);
  // From one still there, around the end and back.
  expect([nextOf(1, 1, 1, 2), nextOf(-1, 0, 0, 2)]).toEqual([0, 1]);
  // Nothing was read yet.
  expect([nextOf(1, -1, null, 3), nextOf(-1, -1, null, 3), nextOf(1, -1, null, 0)]).toEqual([
    0, 2, -1,
  ]);
});

it("lists each folder once", () => {
  const files = ["src/a.ts", "test/a.ts", "src/b.ts"].map((path) => ({ ...file, path }));
  expect(byFolder(files).map(({ path }) => path)).toEqual(["src/a.ts", "src/b.ts", "test/a.ts"]);
});
