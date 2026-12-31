import { describe, expect, it } from "vitest";
import { moveWithinGroup } from "@/lib/sidebar-manual-order";
import {
  HOME_SECTION_IDS,
  homeColumns,
  parseHomeHidden,
  parseHomeOrder,
  serializeHomeSections,
} from "./home-sections";

describe("home sections", () => {
  it("reads the stored order, each known section once", () => {
    const [status, ...rest] = HOME_SECTION_IDS;
    const raw = serializeHomeSections([status, ...rest.toReversed()]);
    expect(parseHomeOrder(raw)).toEqual([status, ...rest.toReversed()]);
    expect(parseHomeOrder(null)).toEqual(HOME_SECTION_IDS);
    expect(new Set(parseHomeOrder("tasks,weather,tasks,agents"))).toEqual(
      new Set(HOME_SECTION_IDS),
    );
  });

  it("keeps the status first, whatever was dropped above it", () => {
    const order = parseHomeOrder("tasks,status,changes");
    expect(order[0]).toBe("status");
    expect(order[1]).toBe("tasks");
  });

  it("puts a section an older order does not know after the one it follows by default", () => {
    const before = HOME_SECTION_IDS.filter((id) => id !== "objects" && id !== "status");
    const moved = moveWithinGroup(before, "agents", "changes", "before");
    const order = parseHomeOrder(serializeHomeSections(moved ?? []));
    expect(order[0]).toBe("status");
    expect(order[order.indexOf("agents") + 1]).toBe("objects");
  });

  it("hides the messages until told otherwise", () => {
    expect([...parseHomeHidden(null)]).toEqual(["messages"]);
    expect([...parseHomeHidden("")]).toEqual([]);
    expect([...parseHomeHidden("ports,weather")]).toEqual(["ports"]);
  });

  it("shares the sections between columns without losing one", () => {
    const [left, right] = homeColumns(["changes", "pull-requests", "tasks", "ports"], 2);
    expect(left).toEqual(["changes", "ports"]);
    expect(right).toEqual(["pull-requests", "tasks"]);
    expect(homeColumns(["changes", "tasks"], 1)).toEqual([["changes", "tasks"]]);
  });
});
