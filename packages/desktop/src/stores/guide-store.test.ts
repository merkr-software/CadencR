import { beforeEach, describe, expect, it } from "vitest";
import { useGuideStore } from "./guide-store";

const state = () => useGuideStore.getState();

describe("guide store", () => {
  beforeEach(() => useGuideStore.setState({ playing: null, moments: [], over: new Set() }));

  it("plays one guide at a time, from its first step", () => {
    state().play("worktrees", "auto");
    state().goTo(1);
    expect(state().playing).toEqual({ id: "worktrees", origin: "auto", step: 1, tour: [], run: 1 });
    const tour = ["worktrees", "agents-grids"] as const;
    state().play("agents-grids", "user", tour);
    expect(state().playing).toEqual({ id: "agents-grids", origin: "user", step: 0, tour, run: 2 });
    state().close();
    state().goTo(1);
    expect(state().playing).toBeNull();
  });

  it("keeps a moment while another surface still shows it", () => {
    const first = state().enterMoment("worktrees");
    state().enterMoment("agents-grids");
    const second = state().enterMoment("worktrees");
    second();
    expect(state().moments).toEqual(["worktrees", "agents-grids"]);
    first();
    first();
    expect(state().moments).toEqual(["agents-grids"]);
  });
});
