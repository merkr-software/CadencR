// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isPaneInUse, useAgentsViewStore } from "./agents-view-store";

const store = () => useAgentsViewStore.getState();
const working = () => "working" as const;
const initial = useAgentsViewStore.getState();
const NOT_NARROWED = { filtered: null, dismissed: initial.dismissed };

function show(...screen: number[]): void {
  store().commitMembers({ screen, added: [], removed: [] }, NOT_NARROWED);
}

function saved(): Record<string, unknown> {
  return JSON.parse(localStorage.getItem("cadencr.agents-view") ?? "{}") as Record<string, unknown>;
}

describe("agents view store", () => {
  beforeEach(() => {
    localStorage.clear();
    useAgentsViewStore.setState(initial, true);
  });

  it("keeps the places, the layout and the sizes on this device, not the filter", () => {
    show(1, 2, 3);
    store().swap(1, 3);
    store().setSizes({ widths: { 3: 1.2 } });
    store().keepSizes();
    store().setFilter({ scope: "forMe", chips: [{ key: "provider", value: "codex" }] });
    expect(saved()).toMatchObject({ screen: [3, 2, 1], widths: { 3: 1.2 }, layout: "grid" });
    expect(saved()).not.toHaveProperty("chips");
    expect(saved()).not.toHaveProperty("scope");
  });

  it("writes nothing when the agents moved on without changing the screen", () => {
    show(1, 2);
    localStorage.clear();
    const { screen, added, removed } = store();
    store().commitMembers({ screen, added, removed }, NOT_NARROWED);
    expect(localStorage.length).toBe(0);
  });

  it("hands the focus to the pane that takes the place of the one taken off", () => {
    show(1, 2, 3);
    store().activate(2);
    store().remove([2], working);
    expect(store().activeId).toBe(3);
    store().remove([3], working);
    expect(store().activeId).toBe(1);
  });

  it("puts tidied agents back exactly where they were, and keeps the newcomers", () => {
    show(1, 2, 3, 4);
    const undo = store().remove([2, 4], () => "idle");
    expect(store().screen).toEqual([1, 3]);
    store().add(9, "working");
    undo();
    expect(store().screen).toEqual([1, 2, 3, 4, 9]);
  });

  it("keeps the swaps made since a removal that is undone", () => {
    show(1, 2, 3);
    const undo = store().remove([3], working);
    store().swap(1, 2);
    undo();
    expect(store().screen).toEqual([2, 3, 1]);
    expect(store().removed).toEqual([]);
  });

  it("undoes a removal from a narrowed view without undoing the one from the screen", () => {
    show(1, 2);
    store().remove([1], working);
    store().setFilter({ scope: "working" });
    store().commitMembers(store(), { filtered: [1, 2], dismissed: [] });
    const undo = store().remove([1], working);
    expect(store().filtered).toEqual([2]);
    undo();
    expect(store().filtered).toEqual([1, 2]);
    expect(store().dismissed).toEqual([]);
    expect(store().screen).toEqual([2]);
    expect(store().removed).toEqual([{ id: 1, state: "working" }]);
  });

  it("reads back what it kept", async () => {
    show(4, 5);
    store().remove([5], working);
    store().setSizes({ widths: { 4: 1.4 }, splits: { 4: 0.6 } });
    store().keepSizes();
    vi.resetModules();
    const { useAgentsViewStore: reopened } = await import("./agents-view-store");
    expect(reopened.getState()).toMatchObject({
      screen: [4],
      removed: [{ id: 5, state: "working" }],
      widths: { 4: 1.4 },
      splits: { 4: 0.6 },
    });
  });

  it("moves the enlarged pane along with the active one", () => {
    show(1, 2);
    store().setZoomed(1);
    store().activate(2);
    expect(store().zoomedId).toBe(2);
    store().setZoomed(null);
    store().activate(1);
    expect(store().zoomedId).toBeNull();
  });

  it("makes the active agent the lead, and swapping with the lead trades that place", () => {
    show(1, 2, 3);
    store().activate(2);
    store().setLayout("lead");
    expect(store().leadId).toBe(2);
    store().swap(2, 3);
    expect(store().leadId).toBe(3);
  });

  it("swaps in the narrowed view and on the screen behind it", () => {
    show(1, 2, 3);
    store().setFilter({ scope: "working", chips: [] });
    store().commitMembers(store(), { filtered: [1, 3], dismissed: [] });
    store().swap(1, 3);
    expect(store().filtered).toEqual([3, 1]);
    expect(store().screen).toEqual([3, 2, 1]);
  });

  it("knows the pane in use only while the page shows it", () => {
    show(1, 2);
    store().activate(2);
    expect(isPaneInUse(2)).toBe(false);
    store().setOnPage([1, 2]);
    expect(isPaneInUse(2)).toBe(true);
    expect(isPaneInUse(1)).toBe(false);
    store().setOnPage([]);
    expect(isPaneInUse(2)).toBe(false);
    expect(saved()).not.toHaveProperty("onPage");
  });
});
