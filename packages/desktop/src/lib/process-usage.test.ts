import { describe, expect, it } from "vitest";
import type { FeatureResources, ProcessResources } from "@/api/generated";
import { groupProcesses, sortedConversations, sortedProcesses, usageScale } from "./process-usage";

const MB = 1024 ** 2;

function process(
  pid: number,
  name: string,
  cpu: number,
  megabytes: number,
  source: ProcessResources["source"] = "agent_child",
): ProcessResources {
  return { pid, name, source, cpu_percent: cpu, memory_bytes: megabytes * MB };
}

function conversation(featureId: number, processes: ProcessResources[]): FeatureResources {
  return {
    feature_id: featureId,
    title: `Conversation ${featureId}`,
    project_id: 1,
    project_name: "web",
    runtime_provider: "claude_code",
    processes,
  };
}

describe("groupProcesses", () => {
  it("adds up a name within its source and puts the heaviest first", () => {
    const groups = groupProcesses([
      process(1, "claude", 1, 400, "agent"),
      process(2, "rustc", 90, 300),
      process(3, "node", 0, 50),
      process(4, "rustc", 80, 200),
      process(5, "node", 0, 50, "terminal"),
    ]);
    expect(groups).toEqual([
      { name: "rustc", source: "agent_child", count: 2, cpu_percent: 170, memory_bytes: 500 * MB },
      { name: "claude", source: "agent", count: 1, cpu_percent: 1, memory_bytes: 400 * MB },
      { name: "node", source: "agent_child", count: 1, cpu_percent: 0, memory_bytes: 50 * MB },
      { name: "node", source: "terminal", count: 1, cpu_percent: 0, memory_bytes: 50 * MB },
    ]);
  });
});

describe("sortedProcesses", () => {
  const conversations = [
    conversation(5, [process(1, "claude", 3, 400), process(2, "rustc", 95, 120)]),
    conversation(6, [process(3, "vite", 20, 900)]),
  ];
  const pids = (sort: "cpu" | "memory", from = conversations): number[] =>
    sortedProcesses(from, sort).map((entry) => entry.process.pid);

  it("ranks the processes of every conversation together", () => {
    expect(pids("cpu")).toEqual([2, 3, 1]);
    expect(pids("memory")).toEqual([3, 1, 2]);
    expect(sortedProcesses(conversations, "cpu")[1]?.conversation.feature_id).toBe(6);
  });

  it("keeps idle processes in place when only the noise under a percent moves", () => {
    const idle = (first: number, second: number): FeatureResources[] => [
      conversation(5, [process(8, "zsh", first, 4), process(9, "zsh", second, 4)]),
    ];
    expect(pids("cpu", idle(0.1, 0.3))).toEqual([8, 9]);
    expect(pids("cpu", idle(0.3, 0.1))).toEqual([8, 9]);
  });
});

describe("sortedConversations", () => {
  const order = (from: FeatureResources[], sort: "cpu" | "memory"): [number, number[]][] =>
    sortedConversations(from, sort).map((group) => [
      group.conversation.feature_id,
      group.processes.map((entry) => entry.pid),
    ]);

  it("ranks conversations by their total, not by their heaviest process", () => {
    const conversations = [
      conversation(5, [process(1, "vite", 60, 900)]),
      conversation(6, [process(2, "rustc", 40, 100), process(3, "rustc", 45, 90)]),
    ];
    expect(order(conversations, "cpu")).toEqual([
      [6, [3, 2]],
      [5, [1]],
    ]);
    expect(order(conversations, "memory")).toEqual([
      [5, [1]],
      [6, [2, 3]],
    ]);
    expect(sortedConversations(conversations, "cpu")[0]?.usage).toEqual({
      cpu_percent: 85,
      memory_bytes: 190 * MB,
    });
  });

  it("keeps idle conversations in place when only the noise under a percent moves", () => {
    const idle = (first: number, second: number): FeatureResources[] => [
      conversation(6, [process(1, "zsh", first, 4)]),
      conversation(5, [process(2, "zsh", second, 4)]),
    ];
    expect(order(idle(0.4, 0.1), "cpu")).toEqual(order(idle(0.1, 0.4), "cpu"));
    expect(order(idle(0.4, 0.1), "cpu").map(([featureId]) => featureId)).toEqual([5, 6]);
  });
});

describe("usageScale", () => {
  it("is the largest of each figure, and at least one core and half a gigabyte", () => {
    expect(usageScale([])).toEqual({ cpu_percent: 100, memory_bytes: 512 * MB });
    expect(
      usageScale([
        { cpu_percent: 250, memory_bytes: 300 * MB },
        { cpu_percent: 40, memory_bytes: 3000 * MB },
      ]),
    ).toEqual({ cpu_percent: 250, memory_bytes: 3000 * MB });
  });
});
