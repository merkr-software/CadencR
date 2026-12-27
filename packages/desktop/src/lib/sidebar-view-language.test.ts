import { describe, expect, it } from "vitest";
import type { Project } from "@/api/generated";
import { parseViewText, quoteViewValue } from "@/lib/sidebar-view-language";

const PROJECTS: Project[] = ["Core App", "Marketing", "Agent Lab"].map((name, index) => ({
  created_at: "2026-01-01 00:00:00",
  id: index + 1,
  name,
  path: `/repo/${index + 1}`,
  path_missing: false,
}));

const parse = (text: string) => parseViewText(text, PROJECTS);

describe("parseViewText", () => {
  it("reads the keys and keeps the rest as text", () => {
    expect(parse('/last:20 /project:"Core App" /sort:-message auth bug')).toEqual({
      freshMinutes: 20,
      projectIds: [1],
      excludedTitles: [],
      pinnedOnly: false,
      text: "auth bug",
      sortOrder: "activity_asc",
    });
  });

  it("sets nothing for an empty text", () => {
    expect(parse("")).toEqual({
      freshMinutes: null,
      projectIds: [],
      excludedTitles: [],
      pinnedOnly: false,
      text: "",
      sortOrder: null,
    });
  });

  it("treats key:value without a slash, and unknown keys, as text", () => {
    expect(parse('last:20 project:"Core App" auth')).toMatchObject({
      freshMinutes: null,
      projectIds: [],
      text: 'last:20 project:"Core App" auth',
    });
    expect(parse("/unknown:value auth")).toMatchObject({ text: "/unknown:value auth" });
  });

  it("reads several projects, by name then by id, once each", () => {
    expect(parse('/project:"Core App"|marketing|1|nope').projectIds).toEqual([1, 2]);
    expect(parse("/project:3").projectIds).toEqual([3]);
    expect(parse("/project:all").projectIds).toEqual([]);
  });

  it("reads hours, any time, and leaves a wrong window out", () => {
    expect(parse("/last:2h").freshMinutes).toBe(120);
    expect(parse("/last:20 /last:all").freshMinutes).toBeNull();
    expect(parse("/last:soon").freshMinutes).toBeNull();
  });

  it("reads the sort order and leaves a wrong one out", () => {
    expect(parse("/sort:attention").sortOrder).toBe("attention");
    expect(parse("/sort:created").sortOrder).toBe("created_desc");
    expect(parse("/sort:-created").sortOrder).toBe("created_asc");
    expect(parse("/sort:wat").sortOrder).toBeNull();
  });

  it("reads excluded titles, quoted ones whole, once each", () => {
    expect(parse('/exclude:auth|"Docs site"|AUTH bug')).toMatchObject({
      excludedTitles: ["auth", "Docs site"],
      text: "bug",
    });
  });

  it("reads /pin as a yes or no", () => {
    expect(parse("/pin:true review")).toMatchObject({ pinnedOnly: true, text: "review" });
    expect(parse("/pin:").pinnedOnly).toBe(true);
    expect(parse("/pin:false").pinnedOnly).toBe(false);
  });

  it("reads back what quoteViewValue wrote", () => {
    expect(parse(`/project:${quoteViewValue("Agent Lab")}`).projectIds).toEqual([3]);
    expect(quoteViewValue("auth")).toBe("auth");
  });
});
