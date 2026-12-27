import { describe, expect, it } from "vitest";
import { missionsOf } from "./missions";

type Launched = { id: number; title: string; spawned_by_feature_id?: number | null };

function missions(...features: Launched[]) {
  return missionsOf(new Map(features.map((feature) => [feature.id, feature])));
}

describe("missionsOf", () => {
  it("groups an agent with all those it launched, and those they launched", () => {
    const found = missions(
      { id: 1, title: "Currencies" },
      { id: 2, title: "Rates", spawned_by_feature_id: 1 },
      { id: 3, title: "Cache", spawned_by_feature_id: 2 },
      { id: 4, title: "Typo", spawned_by_feature_id: null },
    );
    for (const id of [1, 2, 3]) expect(found.get(id)).toEqual({ id: 1, name: "Currencies" });
    expect(found.get(4)).toEqual({ id: 4, name: null });
  });

  it("keeps them together once the first is archived, under the title of the oldest", () => {
    const found = missions(
      { id: 5, title: "Totals", spawned_by_feature_id: 1 },
      { id: 3, title: "Rates", spawned_by_feature_id: 1 },
    );
    expect(found.get(5)).toEqual({ id: 1, name: "Rates" });
    expect(found.get(3)).toEqual({ id: 1, name: "Rates" });
  });

  it("ends on a chain that comes back to itself", () => {
    const found = missions(
      { id: 1, title: "A", spawned_by_feature_id: 2 },
      { id: 2, title: "B", spawned_by_feature_id: 1 },
    );
    expect([...found.keys()]).toEqual([1, 2]);
  });
});
