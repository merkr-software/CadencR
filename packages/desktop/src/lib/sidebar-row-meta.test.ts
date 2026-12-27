import { describe, expect, it } from "vitest";
import type { Feature, PrStatusSnapshot } from "@/api/generated";
import type { PluginIndicators } from "@/lib/plugin-tabs/indicators";
import {
  hasActivityItems,
  hasCodeItems,
  rowMetaItems,
  rowMetaPart,
  type RowMetaInput,
  type RowMetaItems,
} from "./sidebar-row-meta";

const indicator: PluginIndicators = {
  pluginId: "deploy",
  name: "Deployments",
  first: { icon: "rocket" },
  all: [{ icon: "rocket" }],
  updatedAt: "2026-12-25T10:00:00Z",
};

const items: RowMetaItems = {
  subagents: 2,
  branch: "feat/dark-mode",
  label: "bug",
  model: "opus",
  machine: { style: "name", name: "build-box", isSelf: false, online: true },
  stats: { insertions: 3, deletions: 1 } as RowMetaItems["stats"],
  pr: true,
  activity: true,
  ports: true,
  todos: { preview: null, todos: { done: 1, total: 3 }, error: null },
  indicators: [indicator],
};

describe("rowMetaPart", () => {
  it("keeps the branch, diff and pull request on the code line", () => {
    const code = rowMetaPart(items, "code");
    expect(hasCodeItems(code)).toBe(true);
    expect(hasActivityItems(code)).toBe(false);
    expect(code.subagents).toBe(0);
    expect(code.machine).toBeNull();
    expect(code.indicators).toEqual([]);
  });

  it("keeps running sub-agents, label, todos, plugins, activity, ports and model on the activity line", () => {
    const activity = rowMetaPart(items, "activity");
    expect(hasActivityItems(activity)).toBe(true);
    expect(hasCodeItems(activity)).toBe(false);
    expect(activity.subagents).toBe(2);
    expect(activity.machine?.name).toBe("build-box");
    expect(activity.indicators).toEqual([indicator]);
  });

  it("keeps every item without a part", () => {
    expect(rowMetaPart(items, undefined)).toBe(items);
  });
});

describe("rowMetaItems", () => {
  const show = {
    branch: false,
    label: "hidden",
    diff: false,
    pr: true,
    activity: false,
    ports: false,
    provider: "logo",
    machine: "auto",
    todos: false,
    plugins: false,
  } as const;
  const input = (prStatus: Partial<PrStatusSnapshot>): RowMetaInput => ({
    feature: { id: 1, label: null, runtime_provider: null } as unknown as Feature,
    worktree: undefined,
    prStatus: { pr: null, other_prs: [], ...prStatus } as PrStatusSnapshot,
    gitStats: undefined,
    shellCount: 0,
    browserCount: 0,
    downloadCount: 0,
    ports: [],
  });

  it("shows a forge error without a proposal, as the indicator does", () => {
    expect(rowMetaItems(show, input({ error: "auth failed" })).pr).toBe(true);
  });

  it("leaves a forge that needs setting up to the Git tab, as the indicator does", () => {
    expect(rowMetaItems(show, input({ error: "no token", setup_required: true })).pr).toBe(false);
  });

  it("names another machine under auto, never this one", () => {
    const allOff = { ...show, pr: false };
    expect(rowMetaItems(allOff, input({})).machine).toBeNull();
    const remote = { id: "r", name: "build-box", isSelf: false, online: true };
    const onRemote = rowMetaItems(allOff, { ...input({}), machine: remote });
    expect(onRemote.machine?.name).toBe("build-box");
    expect(hasActivityItems(onRemote)).toBe(true);
    const named = rowMetaItems(
      { ...allOff, machine: "name" },
      { ...input({}), selfMachineName: "laptop" },
    );
    expect(named.machine?.name).toBe("laptop");
    // Under the machine lens's header, auto leaves the name to the header.
    expect(
      rowMetaItems(allOff, { ...input({}), machine: remote, underMachineHeader: true }).machine,
    ).toBeNull();
  });

  it("shows what plugins report, unless the option hides it", () => {
    const allOff = { ...show, pr: false };
    const reported = { ...input({}), indicators: [indicator] };
    expect(hasActivityItems(rowMetaItems(allOff, reported))).toBe(false);
    const shown = rowMetaItems({ ...allOff, plugins: true }, reported);
    expect(shown.indicators).toEqual([indicator]);
    expect(hasActivityItems(shown)).toBe(true);
  });

  it("always includes running sub-agents regardless of display options", () => {
    const allOff = { ...show, pr: false };
    const result = rowMetaItems(allOff, { ...input({}), runningSubagentCount: 3 });
    expect(result.subagents).toBe(3);
    expect(hasActivityItems(result)).toBe(true);
  });
});
