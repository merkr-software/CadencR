import { describe, expect, it } from "vitest";
import {
  AUTO_GUIDE_INTERVAL_MS,
  canOpenByItself,
  guidesNewSince,
  guidesToOpen,
  isIntroducedAfter,
  NEWCOMER_BASELINE,
  NEXT_GUIDE_INTERVAL_MS,
  type AutoGuideContext,
} from "./guide-eligibility";
import { guideById, GUIDES } from "./guide-catalog";
import type { GuideId } from "./guide-types";

const guide = guideById("agents-grids");
const NOW = 1_000_000_000;

function context(overrides: Partial<AutoGuideContext> = {}): AutoGuideContext {
  return {
    enabled: true,
    seen: new Set(),
    baseline: NEWCOMER_BASELINE,
    noveltiesSince: null,
    lastAutoAt: null,
    lastGuideAt: null,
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
    const today = context({ lastAutoAt: NOW - 1, lastGuideAt: NOW - 1, noveltiesSince: "0.17.3" });
    expect(canOpenByItself(guide, today)).toBe(true);
    expect(canOpenByItself(guideById("worktrees"), today)).toBe(false);
    expect(canOpenByItself(guide, { ...today, seen: new Set(["agents-grids"]) })).toBe(false);
  });
});

describe("after another guide, whoever opened it", () => {
  it("lets a concept of the past wait, even on a day without its guide", () => {
    const at = (lastGuideAt: number) =>
      canOpenByItself(guideById("worktrees"), context({ lastGuideAt }));
    expect(at(NOW - NEXT_GUIDE_INTERVAL_MS + 1)).toBe(false);
    expect(at(NOW - NEXT_GUIDE_INTERVAL_MS)).toBe(true);
    expect(at(NOW + 5000)).toBe(true);
  });

  it("lets the sidebar wait, even for what an update brought", () => {
    const update = { baseline: "0.17.3", noveltiesSince: "0.17.3" };
    const at = (lastGuideAt: number | null) =>
      canOpenByItself(guideById("usage-limits"), context({ ...update, lastGuideAt }));
    expect(at(null)).toBe(true);
    expect(at(NOW - NEXT_GUIDE_INTERVAL_MS + 1)).toBe(false);
    expect(at(NOW - NEXT_GUIDE_INTERVAL_MS)).toBe(true);
  });

  it("never puts the sidebar first for a newcomer", () => {
    const usageLimits = guideById("usage-limits");
    expect(canOpenByItself(usageLimits, context())).toBe(false);
    // Learnt on another device, or replayed: it is not the first any more.
    expect(canOpenByItself(usageLimits, context({ seen: new Set(["worktrees"]) }))).toBe(true);
    expect(
      canOpenByItself(usageLimits, context({ lastAutoAt: NOW - AUTO_GUIDE_INTERVAL_MS })),
    ).toBe(true);
  });
});

describe("guidesToOpen", () => {
  const ids = (moments: GuideId[], overrides?: Partial<AutoGuideContext>) =>
    guidesToOpen(GUIDES, moments, context(overrides)).map(({ id }) => id);

  it("follows the catalog, whatever came on screen first", () => {
    expect(ids(["worktrees", "council", "mode-model"])).toEqual([
      "mode-model",
      "worktrees",
      "council",
    ]);
  });

  it("puts where the user went before what is always there", () => {
    const lastAutoAt = NOW - AUTO_GUIDE_INTERVAL_MS;
    expect(ids(["for-me", "row-details", "agents-grids"], { lastAutoAt })).toEqual([
      "agents-grids",
      "for-me",
      "row-details",
    ]);
  });

  it("leaves out what may not open", () => {
    expect(ids(["worktrees", "council"], { seen: new Set(["worktrees"]) })).toEqual(["council"]);
  });
});

describe("guidesNewSince", () => {
  it("lists what came after a version and was not seen", () => {
    const guides = [guide, guideById("worktrees"), guideById("council")];
    expect(guidesNewSince(guides, "0.17.0", new Set())).toEqual([guide, guideById("council")]);
    expect(guidesNewSince(guides, "0.17.0", new Set(["agents-grids"]))).toEqual([
      guideById("council"),
    ]);
  });

  it("hides a guide against an unreadable version", () => {
    expect(isIntroducedAfter(guide, "not a version")).toBe(false);
  });
});
