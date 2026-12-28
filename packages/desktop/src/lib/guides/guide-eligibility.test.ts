import { describe, expect, it } from "vitest";
import {
  AUTO_GUIDE_INTERVAL_MS,
  canOpenByItself,
  guidesNewSince,
  isIntroducedAfter,
  NEWCOMER_BASELINE,
  type AutoGuideContext,
} from "./guide-eligibility";
import { guideById, GUIDES } from "./guide-catalog";

const guide = guideById("agents-grids");
const NOW = 1_000_000_000;

function context(overrides: Partial<AutoGuideContext> = {}): AutoGuideContext {
  return {
    enabled: true,
    seen: new Set(),
    baseline: NEWCOMER_BASELINE,
    noveltiesSince: null,
    lastAutoAt: null,
    now: NOW,
    ...overrides,
  };
}

describe("canOpenByItself", () => {
  it("opens a guide of a concept the user did not have", () => {
    expect(canOpenByItself(guide, context())).toBe(true);
    expect(canOpenByItself(guide, context({ baseline: "0.17.3" }))).toBe(true);
  });

  it("stays closed when off, unready, seen or already had", () => {
    expect(canOpenByItself(guide, context({ enabled: false }))).toBe(false);
    expect(canOpenByItself(guide, context({ baseline: null }))).toBe(false);
    expect(canOpenByItself(guide, context({ seen: new Set(["agents-grids"]) }))).toBe(false);
    expect(canOpenByItself(guide, context({ baseline: "0.18.0" }))).toBe(false);
  });

  it("opens at most one a day to a newcomer, and survives a clock set back", () => {
    const recent = NOW - AUTO_GUIDE_INTERVAL_MS + 1;
    expect(canOpenByItself(guide, context({ lastAutoAt: recent }))).toBe(false);
    expect(canOpenByItself(guide, context({ lastAutoAt: NOW - AUTO_GUIDE_INTERVAL_MS }))).toBe(
      true,
    );
    expect(canOpenByItself(guide, context({ lastAutoAt: NOW + 5000 }))).toBe(true);
  });
});

describe("novelties", () => {
  it("each open on the same day, while older concepts wait", () => {
    const today = context({ lastAutoAt: NOW - 1, noveltiesSince: "0.17.3" });
    expect(canOpenByItself(guide, today)).toBe(true);
    expect(canOpenByItself(guideById("worktrees"), today)).toBe(false);
    expect(canOpenByItself(guide, { ...today, seen: new Set(["agents-grids"]) })).toBe(false);
  });
});

describe("guidesNewSince", () => {
  it("lists what came after a version and was not seen", () => {
    expect(guidesNewSince(GUIDES, "0.17.0", new Set()).map(({ id }) => id)).toEqual([
      "agents-grids",
    ]);
    expect(guidesNewSince(GUIDES, "0.17.0", new Set(["agents-grids"]))).toEqual([]);
  });

  it("hides a guide against an unreadable version", () => {
    expect(isIntroducedAfter(guide, "not a version")).toBe(false);
  });
});
