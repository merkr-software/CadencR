import { describe, expect, it } from "vitest";
import type { ImportConversationSummary } from "@/api/generated";
import {
  filterCandidates,
  groupByPlace,
  importKey,
  selectionState,
  toggleCandidates,
  type ImportCandidate,
} from "./import-candidates";

function candidate(
  id: string,
  overrides: Partial<ImportConversationSummary> = {},
  provider = "claude_code",
): ImportCandidate {
  return {
    key: importKey(provider, id),
    provider,
    conversation: {
      source_session_id: id,
      title: id,
      already_imported: false,
      location: { kind: "project", path: "/code" },
      ...overrides,
    },
  };
}
const worktree = (branch: string) => ({ kind: "worktree", path: `/wt/${branch}`, branch }) as const;
const ids = (list: readonly ImportCandidate[]) =>
  list.map(({ conversation }) => conversation.source_session_id);

describe("groupByPlace", () => {
  it("puts the project folder first, then the worktrees by their latest conversation", () => {
    const groups = groupByPlace([
      candidate("undated"),
      candidate("old", { modified_at: "2026-01-01T00:00:00Z", location: worktree("old") }),
      candidate("new", { modified_at: "2026-03-01T00:00:00Z", location: worktree("new") }),
      candidate("dated", { modified_at: "2026-02-01T00:00:00Z" }, "codex_cli"),
    ]);
    expect(groups.map(({ location }) => location.path)).toEqual(["/code", "/wt/new", "/wt/old"]);
    expect(ids(groups[0].candidates)).toEqual(["dated", "undated"]);
  });
});

describe("filterCandidates", () => {
  const all = [
    candidate("Fix the cart"),
    candidate("Add a coupon", { location: worktree("feature/cart") }),
    candidate("Fix the cart", {}, "codex_cli"),
    candidate("Old cart", { already_imported: true }),
  ];
  const filter = { provider: null, query: "", showImported: false };

  it("matches every word in the title or the branch", () => {
    expect(ids(filterCandidates(all, { ...filter, query: "CART" }))).toHaveLength(3);
    expect(ids(filterCandidates(all, { ...filter, query: "cart coupon" }))).toEqual([
      "Add a coupon",
    ]);
  });

  it("narrows to one agent, and leaves out what is imported unless asked", () => {
    expect(filterCandidates(all, { ...filter, provider: "codex_cli" })).toEqual([all[2]]);
    expect(filterCandidates(all, { ...filter, showImported: true })).toHaveLength(4);
  });
});

describe("selection", () => {
  it("completes a partial selection before it clears it, and touches nothing else", () => {
    const group = [candidate("a"), candidate("b")];
    const partial = new Set(["claude_code:a", "claude_code:elsewhere"]);
    expect(selectionState(group, partial)).toBe("indeterminate");
    const full = toggleCandidates(partial, group);
    expect(selectionState(group, full)).toBe(true);
    expect([...toggleCandidates(full, group)]).toEqual(["claude_code:elsewhere"]);
  });

  it("is not checked for an empty list", () => {
    expect(selectionState([], new Set(["a"]))).toBe(false);
  });
});
