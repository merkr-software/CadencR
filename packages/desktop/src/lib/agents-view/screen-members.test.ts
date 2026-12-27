import { describe, expect, it } from "vitest";
import { compareAttention, type AttentionState } from "@/lib/sidebar-attention";
import {
  addToScreen,
  isTidyable,
  putBackInPlace,
  removeFromScreen,
  settleFiltered,
  settleScreen,
  swapPlaces,
  type ScreenMembers,
} from "./screen-members";

const EMPTY: ScreenMembers = { screen: [], picked: [], removed: [] };

function states(byId: Record<number, AttentionState>) {
  return { ids: Object.keys(byId).map(Number), of: (id: number) => byId[id] ?? "idle" };
}

function settle(members: ScreenMembers, byId: Record<number, AttentionState>): ScreenMembers {
  const { ids, of } = states(byId);
  return settleScreen(members, ids, of, {
    isFollowed: () => true,
    staysPicked: (state) => state === "idle",
    compare: (a, b) => compareAttention(of(a), of(b)),
  });
}

describe("settleScreen", () => {
  it("opens on the agents that work or need the user, the most urgent first", () => {
    const members = settle(EMPTY, {
      1: "working",
      2: "idle",
      3: "waiting",
      4: "unread",
      5: "failed",
    });
    expect(members.screen).toEqual([3, 5, 1, 4]);
  });

  it("adds a newcomer at the end, whatever its urgency, so nobody moves", () => {
    const before = settle(EMPTY, { 1: "working", 2: "idle", 3: "working" });
    const after = settle(before, { 1: "working", 2: "waiting", 3: "working" });
    expect(after.screen).toEqual([1, 3, 2]);
  });

  it("keeps an agent that finished and was read", () => {
    const before = settle(EMPTY, { 1: "working", 2: "working" });
    expect(settle(before, { 1: "idle", 2: "working" }).screen).toEqual([1, 2]);
  });

  it("drops a conversation that no longer exists", () => {
    const before = settle(EMPTY, { 1: "working", 2: "working" });
    expect(settle(before, { 2: "working" }).screen).toEqual([2]);
  });

  it("returns the same object when nothing changed, so nothing re-renders", () => {
    const before = settle(EMPTY, { 1: "working", 2: "waiting" });
    expect(settle(before, { 1: "unread", 2: "working" })).toBe(before);
  });
});

describe("taking an agent off the screen", () => {
  const working = settle(EMPTY, { 1: "working", 2: "working" });

  it("leaves it off while its turn goes on, and once it finished", () => {
    const off = removeFromScreen(working, 1, "working");
    expect(settle(off, { 1: "working", 2: "working" }).screen).toEqual([2]);
    expect(settle(off, { 1: "unread", 2: "working" }).screen).toEqual([2]);
  });

  it("brings it back when it asks for something", () => {
    const off = removeFromScreen(working, 1, "working");
    expect(settle(off, { 1: "waiting", 2: "working" }).screen).toEqual([2, 1]);
  });

  it("doesn't bring back the very request it was taken off with, only the next one", () => {
    const waiting = settle(EMPTY, { 1: "waiting" });
    const off = settle(removeFromScreen(waiting, 1, "waiting"), { 1: "waiting" });
    expect(off.screen).toEqual([]);
    const answered = settle(off, { 1: "working" });
    expect(answered.screen).toEqual([]);
    expect(settle(answered, { 1: "waiting" }).screen).toEqual([1]);
  });

  it.each(["idle", "unread"] as const)("brings it back on its next turn, once %s", (ended) => {
    const off = settle(removeFromScreen(working, 1, "working"), { 1: ended, 2: "working" });
    expect(off.screen).toEqual([2]);
    expect(settle(off, { 1: "working", 2: "working" }).screen).toEqual([2, 1]);
  });

  it("brings it back when it fails, not for the failure it was taken off with", () => {
    const off = removeFromScreen(working, 1, "working");
    expect(settle(off, { 1: "failed", 2: "working" }).screen).toEqual([2, 1]);
    const failed = settle(EMPTY, { 1: "failed" });
    const offFailed = settle(removeFromScreen(failed, 1, "failed"), { 1: "failed" });
    expect(offFailed.screen).toEqual([]);
    expect(settle(offFailed, { 1: "working" }).screen).toEqual([1]);
  });
});

describe("a screen that follows only some agents", () => {
  const rules = {
    isFollowed: (id: number) => id < 10,
    staysPicked: () => true,
    compare: (a: number, b: number) => a - b,
  };
  const settleSome = (members: ScreenMembers, byId: Record<number, AttentionState>) => {
    const { ids, of } = states(byId);
    return settleScreen(members, ids, of, rules);
  };

  it("leaves the others out, unless they are picked", () => {
    const members = settleSome(EMPTY, { 1: "working", 12: "waiting", 14: "idle" });
    expect(members.screen).toEqual([1]);
    const picked = settleSome(addToScreen(members, 14), { 1: "working", 14: "working" });
    expect(picked.screen).toEqual([1, 14]);
    expect(picked.picked).toEqual([14]);
  });

  it("puts a picked one at the place asked for", () => {
    expect(addToScreen({ ...EMPTY, screen: [1, 2, 3] }, 9, 1).screen).toEqual([1, 9, 2, 3]);
    expect(addToScreen({ ...EMPTY, screen: [1, 2, 3] }, 3, 0).screen).toEqual([1, 2, 3]);
  });
});

describe("tidying up", () => {
  it("takes finished and read agents, not pinned nor hand-picked ones", () => {
    const members = addToScreen(EMPTY, 7);
    expect(isTidyable(members, 1, "idle", false)).toBe(true);
    expect(isTidyable(members, 1, "unread", false)).toBe(false);
    expect(isTidyable(members, 1, "idle", true)).toBe(false);
    expect(isTidyable(members, 7, "idle", false)).toBe(false);
  });

  it("treats a hand-picked agent like the others once it has worked", () => {
    const picked = addToScreen(EMPTY, 7);
    const worked = settle(picked, { 7: "working" });
    expect(worked.screen).toEqual([7]);
    expect(isTidyable(worked, 7, "idle", false)).toBe(true);
  });
});

describe("putBackInPlace", () => {
  it("puts them where they were among those still there, whatever moved since", () => {
    expect(putBackInPlace([1, 3, 9], [1, 2, 3, 4], [2, 4])).toEqual([1, 2, 3, 4, 9]);
    expect(putBackInPlace([3, 1], [1, 2, 3], [2])).toEqual([3, 1, 2]);
    expect(putBackInPlace([2, 3], [1, 2, 3], [1])).toEqual([1, 2, 3]);
  });
});

describe("swapPlaces", () => {
  it("trades two places and leaves the rest", () => {
    expect(swapPlaces([1, 2, 3, 4], 1, 3)).toEqual([3, 2, 1, 4]);
  });

  it("ignores a conversation that isn't there", () => {
    const ids = [1, 2];
    expect(swapPlaces(ids, 1, 9)).toBe(ids);
  });
});

describe("settleFiltered", () => {
  const { ids, of } = states({ 1: "idle", 2: "waiting", 3: "working", 4: "waiting" });
  const waiting = (id: number) => of(id) === "waiting";

  it("starts with what is on screen, in its order, then the other matches", () => {
    expect(settleFiltered(null, [3, 4], ids, waiting, of)).toEqual([4, 2]);
  });

  it("keeps one that stopped matching, and adds new matches at the end", () => {
    expect(settleFiltered([4, 1], [], ids, waiting, of)).toEqual([4, 1, 2]);
  });
});
