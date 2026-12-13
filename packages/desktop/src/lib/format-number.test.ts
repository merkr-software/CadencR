import { describe, expect, it } from "vitest";
import { formatChartNumber, formatExactNumber, formatPercent } from "./format-number";

describe("formatExactNumber", () => {
  it("groups digits and pads on request", () => {
    expect(formatExactNumber(1284, "en-US")).toBe("1,284");
    expect(formatExactNumber(7, "en-US", 2)).toBe("07");
  });
});

describe("formatPercent", () => {
  it("reads a ratio of 1 as 100%", () => {
    expect(formatPercent(0.42, "en-US")).toBe("42%");
  });
});

describe("formatChartNumber", () => {
  it("groups integers and rounds decimals by magnitude", () => {
    expect(formatChartNumber(12_845, "en-US")).toBe("12,845");
    expect(formatChartNumber(12_345.678, "en-US")).toBe("12,345.7");
    expect(formatChartNumber(3.14159, "en-US")).toBe("3.14");
    expect(formatChartNumber(0.012345, "en-US")).toBe("0.0123");
    expect(formatChartNumber(-42.5, "en-US")).toBe("-42.5");
  });

  it("follows the locale", () => {
    expect(formatChartNumber(12_845.5, "fr-FR")).toBe("12\u202f845,5");
  });

  it("leaves four-digit labels such as years and PR numbers ungrouped", () => {
    expect(formatChartNumber(2024, "en-US")).toBe("2024");
    expect(formatChartNumber(4603, "fr-FR")).toBe("4603");
  });

  it("names non-finite values", () => {
    expect(formatChartNumber(Number.NaN, "en-US")).toBe("NaN");
    expect(formatChartNumber(Number.POSITIVE_INFINITY, "en-US")).toBe("Infinity");
  });
});
