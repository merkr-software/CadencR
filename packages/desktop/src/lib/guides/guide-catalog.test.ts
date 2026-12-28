import { describe, expect, it } from "vitest";
import { compareVersions } from "@/lib/marketplace-versions";
import { GUIDE_GROUPS, GUIDES, guideById, MAX_GUIDE_STEPS } from "./guide-catalog";

describe("guide catalog", () => {
  it("gives every guide a unique id and a version that reads", () => {
    expect(new Set(GUIDES.map(({ id }) => id)).size).toBe(GUIDES.length);
    for (const guide of GUIDES) {
      expect(compareVersions(guide.introducedIn, "0.0.0")).not.toBeNull();
      expect(guideById(guide.id)).toBe(guide);
    }
  });

  it("lists every guide under a heading, and leaves no heading empty", () => {
    const groups = new Set(GUIDES.map(({ group }) => group));
    expect([...groups].toSorted()).toEqual(GUIDE_GROUPS.map(({ id }) => id).toSorted());
  });

  it("keeps every guide between one step and the maximum", () => {
    for (const { steps } of GUIDES) {
      expect(steps.length).toBeGreaterThanOrEqual(1);
      expect(steps.length).toBeLessThanOrEqual(MAX_GUIDE_STEPS);
    }
  });
});
