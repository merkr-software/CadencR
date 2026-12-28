import { describe, expect, it } from "vitest";
import type { FeatureResources } from "@/api/generated";
import { filterConversations } from "./process-filter";

function conversation(
  title: string,
  project: string,
  processes: Record<number, string>,
): FeatureResources {
  return {
    feature_id: title.length,
    title,
    project_id: 1,
    project_name: project,
    runtime_provider: "claude_code",
    processes: Object.entries(processes).map(([pid, name]) => ({
      pid: Number(pid),
      name,
      source: "agent_child",
      cpu_percent: 0,
      memory_bytes: 0,
    })),
  };
}

const ALL = [
  conversation("Login", "web", { 11: "claude", 412: "rustc" }),
  conversation("Résumé", "site", { 13: "node vite.js", 14: "claude" }),
];

function pids(query: string): number[] {
  return filterConversations(ALL, query).flatMap(({ processes }) =>
    processes.map(({ pid }) => pid),
  );
}

describe("filterConversations", () => {
  it("keeps everything, as it is, without a word to match", () => {
    expect(filterConversations(ALL, "  ")).toBe(ALL);
  });

  it("keeps every process of a project or conversation that matches", () => {
    expect(pids("WEB")).toEqual([11, 412]);
    expect(pids("resume")).toEqual([13, 14]);
  });

  it("keeps only the processes that match by name or by the start of their pid", () => {
    expect(pids("claude")).toEqual([11, 14]);
    expect(pids("41")).toEqual([412]);
    expect(pids("12")).toEqual([]);
  });

  it("matches words in any order, across the project and the process", () => {
    expect(pids("claude site")).toEqual([14]);
    expect(pids("site rustc")).toEqual([]);
  });
});
