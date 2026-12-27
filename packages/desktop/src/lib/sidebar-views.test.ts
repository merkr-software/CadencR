import { describe, expect, it } from "vitest";
import type { Feature, FeatureWorktreeInfo, Project } from "@/api/generated";
import type { LensContext } from "@/lib/sidebar-lens";
import { parseSidebarViewQuery } from "@/lib/sidebar-view-query";
import {
  applySidebarView,
  buildSidebarGroups,
  isSidebarListReorderable,
  parseSidebarViews,
  sidebarListMode,
} from "@/lib/sidebar-views";

const NOW = Date.UTC(2026, 9, 12, 12);
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const projects: Project[] = [
  { id: 1, name: "web-app", path: "/w", created_at: minutesAgo(9999) },
  { id: 2, name: "billing-api", path: "/b", created_at: minutesAgo(9999) },
] as Project[];

function feature(id: number, overrides: Partial<Feature> = {}): Feature {
  return {
    id,
    project_id: 1,
    title: `Conversation ${id}`,
    status: "active",
    type: "ws-session",
    is_pinned: false,
    created_at: minutesAgo(1000 + id),
    last_activity_at: minutesAgo(id * 10),
    ...overrides,
  };
}

const features = [
  feature(1, { title: "Fix login", label: "bug", runtime_provider: "claude_code" }),
  feature(2, { project_id: 2, runtime_provider: "codex", is_pinned: true }),
  feature(3, { title: "Refactor billing", label: "Infra", runtime_provider: "codex" }),
  feature(4, { title: "Old notes" }),
];

const states: Record<number, "waiting" | "failed"> = { 2: "waiting", 3: "failed" };
const worktrees = new Map<number, FeatureWorktreeInfo>([
  [3, { feature_id: 3, is_main_worktree: false, worktree_branch: "refactor" }],
] as [number, FeatureWorktreeInfo][]);
const context: LensContext = {
  stateOf: (id) => states[id] ?? "idle",
  worktreeOf: (id) => worktrees.get(id),
  now: NOW,
};

const show = (query: string) =>
  applySidebarView(features, parseSidebarViewQuery(query, projects), context).map((f) => f.id);

describe("sidebar views", () => {
  it("shows everything for an empty query", () => {
    expect(show("")).toEqual([1, 2, 3, 4]);
  });

  it("reads the Agents grid keys: project, pin, exclude, last and free text", () => {
    expect(show("/project:billing-api")).toEqual([2]);
    expect(show("/pin:")).toEqual([2]);
    expect(show('/exclude:"Fix login"')).toEqual([2, 3, 4]);
    // Within 25 minutes, or still waiting on the user (2 is 20 minutes old anyway).
    expect(show("/last:25")).toEqual([1, 2]);
    expect(show("billing")).toEqual([3]);
  });

  it("adds the sidebar keys: status, label, provider and worktree", () => {
    expect(show("/status:waiting|failed")).toEqual([2, 3]);
    expect(show("/label:infra|none")).toEqual([2, 3, 4]);
    expect(show("/provider:claude")).toEqual([1]);
    expect(show("/worktree:yes")).toEqual([3]);
    expect(show("/worktree:no /provider:codex")).toEqual([2]);
  });

  it("orders by the view's /sort:, else keeps the given order", () => {
    expect(show("/sort:created")).toEqual([1, 2, 3, 4]);
    expect(show("/sort:-created")).toEqual([4, 3, 2, 1]);
    const reversed = [...features].reverse();
    const view = (query: string) =>
      applySidebarView(reversed, parseSidebarViewQuery(query, projects), context).map((f) => f.id);
    expect(view("")).toEqual([4, 3, 2, 1]);
    expect(view("/sort:activity")).toEqual([1, 2, 3, 4]);
  });

  it("excludes titles containing an /exclude: value, as the Agents grid does", () => {
    expect(show("/exclude:login")).toEqual([2, 3, 4]);
  });

  it("negates any filter with a leading -", () => {
    expect(show("-/label:bug")).toEqual([2, 3, 4]);
    expect(show("-/label:bug|infra")).toEqual([2, 4]);
    expect(show("-/status:waiting -/status:failed")).toEqual([1, 4]);
    expect(show("-/provider:codex")).toEqual([1, 4]);
    expect(show("-/project:billing-api")).toEqual([1, 3, 4]);
    expect(show("-/pin:true")).toEqual([1, 3, 4]);
    expect(show("-/worktree:yes")).toEqual([1, 2, 4]);
    expect(show("-/last:25")).toEqual([3, 4]);
    expect(show("-login")).toEqual([2, 3, 4]);
    expect(show("/provider:codex -/label:infra")).toEqual([2]);
  });

  it("keeps the - of /sort: values as the ascending order", () => {
    expect(show("-/label:bug /sort:-created")).toEqual([4, 3, 2]);
  });

  it("combines filters with OR and parentheses, AND binding tighter", () => {
    expect(show("/label:bug OR /status:failed")).toEqual([1, 3]);
    expect(show("login OR billing")).toEqual([1, 3]);
    expect(show("/provider:codex /pin:true OR /label:bug")).toEqual([1, 2]);
    expect(show("(/label:bug OR /pin:true) /provider:codex")).toEqual([2]);
    expect(show("-(/provider:codex /status:waiting)")).toEqual([1, 3, 4]);
    expect(show("/provider:codex (/pin:true OR /worktree:yes) -/label:infra")).toEqual([2]);
    expect(show("(/provider:codex /sort:-created)")).toEqual([3, 2]);
  });

  it("repeats a key as AND, unlike the Agents grid that keeps the last one", () => {
    expect(show("/provider:codex /status:waiting|failed /status:failed")).toEqual([3]);
  });

  it("tolerates unbalanced parentheses and dangling operators", () => {
    expect(show("(/label:bug OR /status:failed")).toEqual([1, 3]);
    expect(show("/label:bug)")).toEqual([1]);
    expect(show("/status:waiting OR")).toEqual([2]);
    expect(show("-")).toEqual([1, 2, 3, 4]);
    expect(show("()")).toEqual([1, 2, 3, 4]);
    // A filter that names nothing known is ignored, in an OR too.
    expect(show("/label:bug OR /pin:false")).toEqual([1]);
    // A stray ) is dropped without turning the OR into an AND.
    expect(show("/label:bug) OR /status:failed")).toEqual([1, 3]);
    expect(show("/status:waiting OR /worktree:typo")).toEqual([2]);
  });

  it("keeps the last valid /sort: when a later one does not parse", () => {
    expect(show("/sort:-created /sort:bogus")).toEqual([4, 3, 2, 1]);
  });

  it("returns for any nesting depth", () => {
    expect(show(`${"(".repeat(50_000)}/label:bug`)).toEqual([1, 2, 3, 4]);
    expect(() => show(`${"- ".repeat(50_000)}login`)).not.toThrow();
    expect(() => show(`${"-(".repeat(50_000)}login`)).not.toThrow();
  });

  it("ignores a group past the depth limit whole, and reads what follows it", () => {
    const deep = `${"(".repeat(33)}/label:bug${")".repeat(33)}`;
    expect(show(`${deep} OR /status:failed /sort:-created`)).toEqual([3]);
    expect(show(`${"- ".repeat(33)}/label:bug`)).toEqual([1, 2, 3, 4]);
    expect(show(`${"-(".repeat(33)}/label:bug${")".repeat(33)} /pin:true`)).toEqual([2]);
  });

  it("keeps parentheses inside quoted values", () => {
    const quoted = [feature(7, { title: "Fix (auth) flow" }), feature(8)];
    const shown = applySidebarView(
      quoted,
      parseSidebarViewQuery('/exclude:"(auth)"', projects),
      context,
    );
    expect(shown.map((f) => f.id)).toEqual([8]);
    // Unquoted, the parentheses group: "(auth)" is the word auth.
    const unquoted = parseSidebarViewQuery("/exclude:(auth)", projects);
    expect(applySidebarView(quoted, unquoted, context).map((f) => f.id)).toEqual([7]);
  });

  it("searches a quoted title literally, parentheses and OR included", () => {
    const titles = [
      feature(7, { title: "Fix (auth) flow" }),
      feature(8, { title: "Research OR migration notes" }),
      feature(9, { title: "Migration checklist" }),
    ];
    const ids = (query: string) =>
      applySidebarView(titles, parseSidebarViewQuery(query, projects), context).map((f) => f.id);
    expect(ids('"fix (auth) flow"')).toEqual([7]);
    expect(ids('-"fix (auth)"')).toEqual([8, 9]);
    expect(ids('"research OR migration"')).toEqual([8]);
    expect(ids("research OR migration")).toEqual([8, 9]);
  });

  it("reads SQLite's UTC timestamps (no zone suffix) for /last:", () => {
    const sqlite = (minutes: number) => minutesAgo(minutes).slice(0, 19).replace("T", " ");
    const recent = [
      feature(5, { last_activity_at: sqlite(20) }),
      feature(6, { last_activity_at: sqlite(40) }),
    ];
    const shown = applySidebarView(recent, parseSidebarViewQuery("/last:30", projects), context);
    expect(shown.map((f) => f.id)).toEqual([5]);
  });
});

describe("buildSidebarGroups", () => {
  it("leaves pinned conversations to the Pinned block in a lens, not in a view", () => {
    const lens = sidebarListMode("flat", null);
    const view = sidebarListMode("flat", {
      id: "v",
      name: "Codex",
      query: "/provider:codex",
      version: 2,
    });
    if (lens.kind === "tree" || view.kind === "tree") throw new Error("expected a list");
    const ids = (groups: ReturnType<typeof buildSidebarGroups>) =>
      groups.flatMap((group) => group.features.map((f) => f.id));
    expect(ids(buildSidebarGroups(features, lens, "activity", [], projects, context))).toEqual([
      1, 3, 4,
    ]);
    expect(ids(buildSidebarGroups(features, view, "activity", [], projects, context))).toEqual([
      2, 3,
    ]);
    expect(sidebarListMode("project", null)).toEqual({ kind: "tree" });
  });

  it("orders every lens group by the manual rank", () => {
    const lens = sidebarListMode("flat", null);
    if (lens.kind === "tree") throw new Error("expected a list");
    const [group] = buildSidebarGroups(features, lens, "manual", [4, 3, 1], projects, context);
    expect(group?.features.map((f) => f.id)).toEqual([4, 3, 1]);
  });
});

describe("isSidebarListReorderable", () => {
  it("refuses a view that sorts itself", () => {
    const lens = sidebarListMode("status", null);
    const plain = sidebarListMode("flat", {
      id: "v",
      name: "All",
      query: "/provider:codex",
      version: 2,
    });
    const sorted = sidebarListMode("flat", {
      id: "s",
      name: "New",
      query: "/sort:created",
      version: 2,
    });
    if (lens.kind === "tree" || plain.kind === "tree" || sorted.kind === "tree") {
      throw new Error("expected a list");
    }
    expect(isSidebarListReorderable(lens, projects)).toBe(true);
    expect(isSidebarListReorderable(plain, projects)).toBe(true);
    expect(isSidebarListReorderable(sorted, projects)).toBe(false);
  });
});

describe("parseSidebarViews", () => {
  it("reads the saved list and reports a broken one", () => {
    expect(
      parseSidebarViews('[{"id":"a","name":"Mine","query":"/pin:","version":2}]').views,
    ).toEqual([{ id: "a", name: "Mine", query: "/pin:", version: 2 }]);
    expect(parseSidebarViews(null)).toEqual({ views: [], error: null });
    expect(parseSidebarViews("{").error).not.toBeNull();
    expect(parseSidebarViews('[{"name":1}]').error).not.toBeNull();
  });

  it("migrates a view saved before the boolean syntax so it keeps its meaning", () => {
    const legacy = (query: string) =>
      parseSidebarViews(JSON.stringify([{ id: "a", name: "Old", query }])).views[0];
    const migrated = legacy("research OR migration");
    expect(migrated).toEqual({
      id: "a",
      name: "Old",
      query: '"research OR migration"',
      version: 2,
    });
    const titles = [
      feature(8, { title: "Research OR migration notes" }),
      feature(9, { title: "Migration checklist" }),
    ];
    const filter = parseSidebarViewQuery(migrated?.query ?? "", projects);
    expect(applySidebarView(titles, filter, context).map((f) => f.id)).toEqual([8]);
    // A repeated key kept its last value; every other word made one phrase.
    expect(legacy("/status:waiting fix /status:failed (auth) -x")?.query).toBe(
      '/status:failed "fix (auth) -x"',
    );
    expect(legacy("/exclude:fix(auth) /sort:created /sort:bogus /label:")?.query).toBe(
      '/exclude:"fix(auth)" /label: /sort:created /sort:bogus',
    );
    expect(legacy("")?.query).toBe("");
    // The old parser ignored a /last: it could not read, and took any worktree value but yes as no.
    expect(legacy("/last:25 /last:bogus")?.query).toBe("/last:25");
    expect(legacy("/last:2h /last:all")?.query).toBe("");
    expect(legacy("/worktree:typo")?.query).toBe("/worktree:no");
    expect(legacy("/worktree:")?.query).toBe("/worktree:yes");
    expect(legacy("/sort:(created)")?.query).toBe('/sort:"(created)"');
    // Reading the migrated list again changes nothing.
    const once = parseSidebarViews(JSON.stringify([migrated])).views;
    expect(once).toEqual([migrated]);
  });
});
