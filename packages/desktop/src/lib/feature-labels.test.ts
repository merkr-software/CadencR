import { describe, expect, it } from "vitest";
import { sortLabels } from "./feature-labels";

describe("sortLabels", () => {
  it("ignores case, as plain SQL order would not, and leaves its input alone", () => {
    const labels = ["Zebra", "apple", "Étude", "banana"];
    expect(sortLabels(labels)).toEqual(["apple", "banana", "Étude", "Zebra"]);
    expect(labels[0]).toBe("Zebra");
  });
});
