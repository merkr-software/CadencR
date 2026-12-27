// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { AttentionState } from "@/lib/sidebar-attention";
import { nextCallingAgent } from "./useAgentsActions";

function agents(states: Record<number, AttentionState>) {
  return {
    ids: Object.keys(states).map(Number),
    stateOf: (id: number): AttentionState => states[id] ?? "idle",
  };
}

describe("nextCallingAgent", () => {
  const data = agents({ 1: "failed", 2: "working", 3: "waiting", 4: "unread", 5: "waiting" });

  it("goes around the agents that wait, then those that failed", () => {
    expect(nextCallingAgent(data, [], null)).toBe(3);
    expect(nextCallingAgent(data, [], 3)).toBe(5);
    expect(nextCallingAgent(data, [], 5)).toBe(1);
    expect(nextCallingAgent(data, [], 1)).toBe(3);
  });

  it("starts from the most urgent one when the active pane doesn't call", () => {
    expect(nextCallingAgent(data, [], 2)).toBe(3);
  });

  it("goes through the agents on screen before those of other grids", () => {
    expect(nextCallingAgent(data, [1, 2, 5], null)).toBe(5);
    expect(nextCallingAgent(data, [1, 2, 5], 5)).toBe(1);
    expect(nextCallingAgent(data, [1, 2, 5], 1)).toBe(3);
  });

  it("finds nobody when agents only work or have finished", () => {
    expect(nextCallingAgent(agents({ 2: "working", 4: "unread" }), [2, 4], 2)).toBeNull();
  });
});
