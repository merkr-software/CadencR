import { beforeEach, describe, expect, it } from "vitest";
import type { AgentBlock } from "@/api/generated";
import { serverBlocksToAgentBlocks } from "@/lib/agent-state-blocks";
import { deriveAgentStreamDisplayBlocks } from "@/lib/agent-stream-display";
import { queryClient } from "@/lib/queryClient";
import { subagentReport } from "@/lib/subagents/subagent-report";
import type { AgentBlockData } from "@/types/agent-block";
import type { StoreAccessors } from "./ws-envelope-handler";
import { handleMessageBatch } from "./ws-message-envelope-handler";
import { SessionTransportRegistry } from "./ws-session-transport";
import { createSessionEntry, type SessionEntry, type WsSessionStore } from "./ws-session-types";
import { handleSubagentUpdated } from "./ws-subagent-handlers";
import { mergeCanonicalBlocks } from "./ws-user-message-reconciliation";

function liveSession(): StoreAccessors & { blocks: () => AgentBlockData[] } {
  const session: SessionEntry = { ...createSessionEntry(), featureId: 7, sessionDbId: 1 };
  let state = { sessions: { s1: session } } as unknown as WsSessionStore;
  return {
    get: () => state,
    set: (partial) => {
      state = { ...state, ...partial };
    },
    transport: new SessionTransportRegistry(),
    getSession: (id) => state.sessions[id],
    blocks: () => state.sessions.s1.blocks,
  };
}

const call = (id: string, name: string, input: object, parent: string | null = null) => ({
  type: "assistant",
  parent_tool_use_id: parent,
  message: { id: `m-${id}`, content: [{ type: "tool_use", id, name, input }] },
});

const result = (id: string, content: string, isError = false) => ({
  type: "user",
  parent_tool_use_id: null,
  message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }] },
});

const run = (toolUseId: string, status = "running") => ({
  sessionId: 1,
  toolUseId,
  status,
  agentName: "audit",
  modelResolved: false,
  background: false,
  startedAt: "2026-12-30 10:00:00",
});

const receive = (ctx: StoreAccessors, blocks: object[]) =>
  handleMessageBatch(ctx, "s1", [{ blocks }]);

describe("a skill that turns out to run in a sub-agent", () => {
  beforeEach(() => queryClient.clear());

  it("becomes a card holding its actions and its report", () => {
    const ctx = liveSession();
    receive(ctx, [call("sk", "Skill", { skill: "audit" })]);
    expect(ctx.blocks()[0].childBlocks).toBeUndefined();

    handleSubagentUpdated(ctx, "s1", run("sk"));
    expect(ctx.blocks()[0]).toMatchObject({ subagent: true, childBlocks: [] });

    receive(ctx, [call("r1", "Read", { file_path: "/a" }, "sk")]);
    receive(ctx, [result("sk", "Two issues")]);

    const [card, ...others] = deriveAgentStreamDisplayBlocks(ctx.blocks());
    expect(others).toEqual([]);
    expect(card.childBlocks?.map((child) => child.type)).toEqual(["tool_call", "tool_result"]);
    expect(card.taskComplete).toBe(true);
    expect(subagentReport(card.childBlocks ?? [])).toBe("Two issues");
  });

  it("keeps its blocks as they are on the pushes that follow", () => {
    const ctx = liveSession();
    receive(ctx, [call("sk", "Skill", { skill: "audit" })]);
    handleSubagentUpdated(ctx, "s1", run("sk"));
    const blocks = ctx.blocks();
    handleSubagentUpdated(ctx, "s1", run("sk", "completed"));
    expect(ctx.blocks()).toBe(blocks);
  });

  it("gathers the rows that came before the registry named it", () => {
    const ctx = liveSession();
    receive(ctx, [
      call("sk", "Skill", { skill: "audit" }),
      call("r1", "Read", { file_path: "/a" }, "sk"),
      result("sk", "Two issues"),
    ]);
    handleSubagentUpdated(ctx, "s1", run("sk", "completed"));

    expect(ctx.blocks()).toHaveLength(1);
    const children = ctx.blocks()[0].childBlocks ?? [];
    expect(children.map((child) => child.toolUseId)).toEqual(["r1", "sk"]);
    expect(subagentReport(children)).toBe("Two issues");
  });

  it("nests under the sub-agent that called it", () => {
    const ctx = liveSession();
    receive(ctx, [
      call("ag", "Agent", { description: "Audit" }),
      call("sk", "Skill", { skill: "audit" }, "ag"),
    ]);
    handleSubagentUpdated(ctx, "s1", run("sk"));
    receive(ctx, [call("r1", "Read", { file_path: "/a" }, "sk")]);

    const nested = ctx.blocks()[0].childBlocks?.[0];
    expect(nested).toMatchObject({ toolUseId: "sk", subagent: true });
    expect(nested?.childBlocks?.map((child) => child.toolUseId)).toEqual(["r1"]);
  });

  it("does not touch a skill the registry never names", () => {
    const ctx = liveSession();
    receive(ctx, [
      call("sk", "Skill", { skill: "deploy" }),
      result("sk", "Launching skill: deploy"),
    ]);
    handleSubagentUpdated(ctx, "s1", run("another-call"));
    const [skill, ...others] = deriveAgentStreamDisplayBlocks(ctx.blocks());
    expect(others).toEqual([]);
    expect(skill.subagent).toBeUndefined();
    expect(skill.childBlocks).toBeUndefined();
  });

  const persisted = [
    {
      id: "msg-1",
      type: "tool_call",
      content: '{"skill":"audit"}',
      toolName: "Skill",
      toolArgs: '{"skill":"audit"}',
      toolUseId: "sk",
      subagent: true,
      childBlocks: [
        { id: "msg-2", type: "tool_call", content: "{}", toolName: "Read", toolUseId: "r1" },
        {
          id: "msg-3",
          type: "tool_result",
          content: "Two issues",
          toolUseId: "sk",
          sourceToolName: "Skill",
          subagent: true,
        },
      ],
    },
  ] as unknown as AgentBlock[];

  it("reads the same from history", () => {
    const [card] = deriveAgentStreamDisplayBlocks(serverBlocksToAgentBlocks(persisted));
    expect(card).toMatchObject({ subagent: true, taskComplete: true });
    expect(subagentReport(card.childBlocks ?? [])).toBe("Two issues");
  });

  it("takes its role from history when the push was missed", () => {
    const ctx = liveSession();
    receive(ctx, [call("sk", "Skill", { skill: "audit" })]);
    const held = ctx.blocks().map((block) => ({ ...block, messageDbId: 1 }));
    const [card, ...others] = mergeCanonicalBlocks(held, serverBlocksToAgentBlocks(persisted));
    expect(others).toEqual([]);
    expect(card.subagent).toBe(true);
    expect(card.childBlocks).toHaveLength(2);
  });

  it("gathers the rows it holds when its role comes from history", () => {
    const ctx = liveSession();
    receive(ctx, [
      call("sk", "Skill", { skill: "audit" }),
      call("r2", "Grep", { pattern: "x" }, "sk"),
      result("sk", "Two issues"),
    ]);
    expect(ctx.blocks()).toHaveLength(3);
    const dbIds: Record<string, number> = { tool_call: 1, tool_result: 3 };
    const held = ctx
      .blocks()
      .map((block) =>
        block.toolUseId === "sk" ? { ...block, messageDbId: dbIds[block.type] } : block,
      );
    const [card, ...others] = mergeCanonicalBlocks(held, serverBlocksToAgentBlocks(persisted));
    expect(others).toEqual([]);
    expect(card.childBlocks?.map((child) => child.toolUseId).sort()).toEqual(["r1", "r2", "sk"]);
  });

  it("leaves a dispatch tool's held blocks alone: they were a card from the start", () => {
    const ctx = liveSession();
    receive(ctx, [call("ag", "Agent", { description: "Audit" })]);
    const held = ctx.blocks().map((block) => ({ ...block, messageDbId: 1 }));
    const incoming = [
      { id: "msg-1", type: "tool_call", content: "{}", toolName: "Agent", toolUseId: "ag" },
    ].map((block) => ({ ...block, subagent: true, childBlocks: [] })) as unknown as AgentBlock[];
    expect(mergeCanonicalBlocks(held, serverBlocksToAgentBlocks(incoming))[0]).toBe(held[0]);
  });
});
