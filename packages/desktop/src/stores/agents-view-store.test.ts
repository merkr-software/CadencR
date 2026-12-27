// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACTIVE_GRID_ID, addAll } from "@/lib/agents-view/agents-grid";
import { isPaneInUse, useAgentsViewStore } from "./agents-view-store";
import { changeGrid, currentGrid } from "./agents-view-types";

const KEY = "cadencr.agents-view";
const store = () => useAgentsViewStore.getState();
const grid = () => currentGrid(store());
const names = () => store().grids.map(({ name }) => name);
const working = () => "working" as const;
const initial = useAgentsViewStore.getState();
const NOT_NARROWED = { filtered: null, dismissed: initial.dismissed };

/** Put these on the grid shown, as if they had come by themselves. */
function show(...screen: number[]): void {
  const { grids, gridId } = store();
  store().commit(
    changeGrid(grids, gridId, (current) => ({ ...current, screen })),
    NOT_NARROWED,
  );
}

function narrow(filtered: readonly number[]): void {
  store().setFilter({ onlyForMe: true });
  store().commit(store().grids, { filtered, dismissed: [] });
}

function saved(): { gridId: number; grids: Record<string, unknown>[] } {
  return JSON.parse(localStorage.getItem(KEY) ?? "{}") as ReturnType<typeof saved>;
}

async function reopen(): Promise<typeof store> {
  vi.resetModules();
  const { useAgentsViewStore: reopened } = await import("./agents-view-store");
  return reopened.getState;
}

beforeEach(() => {
  localStorage.clear();
  useAgentsViewStore.setState(initial, true);
});

describe("the panes of a grid", () => {
  it("keeps the places, the layout and the sizes on this device, not the filter", () => {
    show(1, 2, 3);
    store().swap(1, 3);
    store().setSizes({ widths: { 3: 1.2 } });
    store().keepSizes();
    store().setFilter({ onlyForMe: true, chips: [{ key: "provider", value: "codex" }] });
    expect(saved().grids[0]).toMatchObject({
      screen: [3, 2, 1],
      widths: { 3: 1.2 },
      layout: "grid",
    });
    expect(Object.keys(saved())).toEqual(["gridId", "grids"]);
  });

  it("writes nothing when the agents moved on without changing a grid", () => {
    show(1, 2);
    localStorage.clear();
    store().commit(store().grids, NOT_NARROWED);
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
    expect(grid().screen).toEqual([1, 3]);
    store().add(9);
    undo();
    expect(grid().screen).toEqual([1, 2, 3, 4, 9]);
  });

  it("keeps the swaps made since a removal that is undone", () => {
    show(1, 2, 3);
    const undo = store().remove([3], working);
    store().swap(1, 2);
    undo();
    expect(grid().screen).toEqual([2, 3, 1]);
    expect(grid().removed).toEqual([]);
  });

  it("picks again the agent whose removal is undone", () => {
    store().createGrid({ screen: [7], picked: [7] });
    const undo = store().remove([7], working);
    expect(grid().picked).toEqual([]);
    undo();
    expect(grid()).toMatchObject({ screen: [7], picked: [7] });
  });

  it("undoes a removal from a narrowed view without undoing the one from the grid", () => {
    show(1, 2);
    store().remove([1], working);
    narrow([1, 2]);
    const undo = store().remove([1], working);
    expect(store().filtered).toEqual([2]);
    undo();
    expect(store().filtered).toEqual([1, 2]);
    expect(store().dismissed).toEqual([]);
    expect(grid().screen).toEqual([2]);
    expect(grid().removed).toEqual([{ id: 1, state: "working" }]);
  });

  it("undoes a removal in the grid it was made in, whatever is shown since", () => {
    show(1, 2);
    const undo = store().remove([1], working);
    store().createGrid({ screen: [5], picked: [5] });
    undo();
    expect(store().grids.map(({ screen }) => screen)).toEqual([[1, 2], [5]]);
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
    expect(grid().leadId).toBe(2);
    store().swap(2, 3);
    expect(grid().leadId).toBe(3);
  });

  it("swaps in the narrowed view and on the grid behind it", () => {
    show(1, 2, 3);
    narrow([1, 3]);
    store().swap(1, 3);
    expect(store().filtered).toEqual([3, 1]);
    expect(grid().screen).toEqual([3, 2, 1]);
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
  });
});

describe("the grids", () => {
  it("shows a new grid whole, and comes back to the pane each one was left on", () => {
    show(1, 2);
    store().activate(2);
    store().setFilter({ onlyForMe: true });
    const id = store().createGrid({ name: "Bugs", screen: [7, 8], picked: [7, 8] });
    expect(store()).toMatchObject({ gridId: id, activeId: null, onlyForMe: false });
    store().activate(8);
    store().showGrid(ACTIVE_GRID_ID);
    expect(store().activeId).toBe(2);
    store().showGrid(id);
    expect(store().activeId).toBe(8);
  });

  it("forgets a grid left with nothing in it", () => {
    store().createGrid();
    expect(store().grids).toHaveLength(2);
    store().showGrid(ACTIVE_GRID_ID);
    expect(store().grids).toHaveLength(1);

    store().createGrid();
    store().startComposing();
    store().stopComposing();
    expect(store()).toMatchObject({ gridId: ACTIVE_GRID_ID, isComposing: false });
    expect(store().grids).toHaveLength(1);
  });

  it("keeps the name a grid has once the user is done composing it", () => {
    const id = store().createGrid({ name: "Shop", screen: [7], picked: [7] });
    store().startComposing();
    expect(grid().isAutoNamed).toBe(true);
    store().stopComposing();
    expect(store().grids.find((one) => one.id === id)).toMatchObject({
      name: "Shop",
      isAutoNamed: false,
    });
  });

  it("goes back to the last grid when one is deleted, and brings it back at its place", () => {
    const first = store().createGrid({ name: "A", screen: [1], picked: [1] });
    const second = store().createGrid({ name: "B", screen: [2], picked: [2] });
    store().createGrid({ name: "C", screen: [3], picked: [3] });
    store().showGrid(first);
    store().showGrid(second);
    const undo = store().deleteGrid(second);
    expect(store().gridId).toBe(first);
    expect(names()).toEqual(["", "A", "C"]);
    undo();
    expect(names()).toEqual(["", "A", "B", "C"]);
    expect(store().gridId).toBe(second);
  });

  it("never deletes the first one", () => {
    store().deleteGrid(ACTIVE_GRID_ID);
    expect(store().grids).toHaveLength(1);
  });

  it("brings a deleted grid back even though another one was made since", () => {
    const id = store().createGrid({ name: "A", screen: [1], picked: [1] });
    const undo = store().deleteGrid(id);
    const other = store().createGrid({ name: "B", screen: [2], picked: [2] });
    expect(other).not.toBe(id);
    undo();
    expect(names()).toEqual(["", "A", "B"]);
    expect(store().gridId).toBe(id);
  });

  it("undoes who a change brought, not what the user did to the grid since", () => {
    const id = store().createGrid({ screen: [1], picked: [1] });
    const undo = store().editGrid(id, (current) => addAll(current, [2]));
    store().editGrid(id, (current) => ({ ...addAll(current, [3]), name: "B" }));
    store().setLayout("columns");
    undo();
    expect(grid()).toMatchObject({ name: "B", screen: [1, 3], picked: [1, 3], layout: "columns" });
  });
});

describe("what this device kept", () => {
  it("reads the grids back, and the one that was shown", async () => {
    show(4, 5);
    store().remove([5], working);
    store().setSizes({ widths: { 4: 1.4 }, splits: { 4: 0.6 } });
    store().keepSizes();
    const follows = [{ name: "Shop", chips: [{ key: "project" as const, value: "1" }], words: "" }];
    const id = store().createGrid({ name: "Shop", follows, columns: 2 });
    const reopened = await reopen();
    expect(reopened().gridId).toBe(id);
    expect(reopened().grids).toMatchObject([
      {
        screen: [4],
        removed: [{ id: 5, state: "working" }],
        widths: { 4: 1.4 },
        splits: { 4: 0.6 },
      },
      { name: "Shop", follows, columns: 2 },
    ]);
  });

  it("brings back a kept grid deleted before another one is made", async () => {
    store().createGrid({ name: "A", screen: [1], picked: [1] });
    const reopened = await reopen();
    const id = reopened().gridId;
    const undo = reopened().deleteGrid(id);
    reopened().createGrid({ name: "B", screen: [2], picked: [2] });
    undo();
    expect(reopened().grids.map(({ name }) => name)).toEqual(["", "A", "B"]);
    expect(reopened().gridId).toBe(id);
  });

  it("makes the first grid of the single screen saved before there were grids", async () => {
    const before = {
      screen: [4, 9],
      added: [9],
      removed: [{ id: 5, state: "working" }],
      layout: "lead",
      leadId: 9,
      widths: { 4: 1.4 },
      splits: {},
    };
    localStorage.setItem(KEY, JSON.stringify(before));
    const reopened = await reopen();
    const { added, ...places } = before;
    expect(reopened().grids).toEqual([
      expect.objectContaining({ id: ACTIVE_GRID_ID, ...places, picked: added, follows: [] }),
    ]);
    expect(reopened().gridId).toBe(ACTIVE_GRID_ID);
  });
});
