import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addGuideAnchor, stubGuideLayout } from "@/test/guide-anchors";
import { findGuideAnchor } from "./guide-anchor";
import { GUIDES } from "./guide-catalog";

beforeEach(stubGuideLayout);

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const SOURCES = import.meta.glob<string>("../../components/**/*.tsx", {
  query: "?raw",
  import: "default",
  eager: true,
});

// A guide whose anchor a redesign dropped never opens, and nothing else says so.
it.each(GUIDES.flatMap(({ steps }) => steps.map(({ anchor }) => anchor)))(
  "has an element in the interface for %s",
  (anchor) => {
    const owners = Object.values(SOURCES).filter((source) =>
      source.includes(`guideAnchor("${anchor}")`),
    );
    expect(owners).toHaveLength(1);
  },
);

describe("findGuideAnchor", () => {
  it("passes over the copy a hidden conversation keeps mounted", () => {
    const hidden = document.createElement("div");
    hidden.hidden = true;
    document.body.append(hidden);
    addGuideAnchor("worktree.mode", hidden);
    expect(findGuideAnchor("worktree.mode")).toBeNull();

    const shown = addGuideAnchor("worktree.mode");
    expect(findGuideAnchor("worktree.mode")).toBe(shown);
  });
});
