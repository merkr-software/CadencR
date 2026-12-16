import { describe, expect, it } from "vitest";
import type { AgentBlock } from "../api/generated";
import type { AgentBlockData } from "@/types/agent-block";
import { shouldGateFullContent } from "@/lib/agent-block-content";
import { BLOCK_CONTENT_MAX_CHARS, TRUNCATION_NOTICE } from "@/lib/block-content-budget";
import {
  applyToolCallUpdates,
  mergeIncrementalBlocks,
  serverBlocksToAgentBlocks,
  type AccumulatedSession,
} from "./useFeatureAgentState-merge";

const OVER_BUDGET = BLOCK_CONTENT_MAX_CHARS + 1000;

const serverBlock = (overrides: Partial<AgentBlock> = {}): AgentBlock =>
  ({
    id: "msg-1",
    type: "text",
    content: "hello",
    parentToolUseId: null,
    ...overrides,
  }) as AgentBlock;

const session = (blocks: AgentBlockData[] = []): AccumulatedSession => ({
  blocks,
  maxMessageId: 0,
  toolUseIdMap: new Map(),
  todos: null,
  hasMore: false,
  oldestMessageId: null,
});

describe("serverBlocksToAgentBlocks", () => {
  it("clamps oversized hydrated content before it is retained", () => {
    const [block] = serverBlocksToAgentBlocks([serverBlock({ content: "x".repeat(OVER_BUDGET) })]);
    expect(block.content.length).toBeLessThan(OVER_BUDGET);
    expect(block.content).toContain(TRUNCATION_NOTICE);
    expect(block.truncatedContent).toBe(true);
  });

  it("clamps child blocks of a subagent too", () => {
    const child = serverBlock({ id: "msg-child", content: "y".repeat(OVER_BUDGET) });
    const [parent] = serverBlocksToAgentBlocks([
      serverBlock({
        id: "msg-parent",
        type: "tool_call",
        toolName: "Task",
        childBlocks: [child] as unknown as AgentBlock["childBlocks"],
      }),
    ]);
    expect(parent.childBlocks?.[0].content).toContain(TRUNCATION_NOTICE);
  });

  it("leaves ordinary content alone", () => {
    const [block] = serverBlocksToAgentBlocks([serverBlock()]);
    expect(block.content).toBe("hello");
    expect(block.truncatedContent).toBe(false);
  });

  it("protects a Bash wire preview when the original size is unknown", () => {
    const content = JSON.stringify({ command: "printf […]", output: "a bounded tail" });
    const [block] = serverBlocksToAgentBlocks([
      serverBlock({ type: "tool_call", toolName: "Bash", content, truncatedContent: true }),
    ]);
    expect(shouldGateFullContent(block)).toBe(true);
    expect(block.content).toBe(content);
  });
});

describe("mergeIncrementalBlocks", () => {
  // Boundary-merged text accumulates across every incremental fetch, so the
  // budget has to hold on the concatenation, not just on each arriving block.
  it("bounds text merged across fetches and flags it", () => {
    const literal = "… content truncated …";
    const acc = session([
      { id: "msg-1", type: "text", content: literal + "a".repeat(OVER_BUDGET / 2) },
    ]);
    mergeIncrementalBlocks(acc, [
      { id: "msg-2", type: "text", content: "b".repeat(OVER_BUDGET), parentToolUseId: null },
    ] as AgentBlockData[]);

    expect(acc.blocks).toHaveLength(1);
    expect(acc.blocks[0].content.length).toBeLessThan(OVER_BUDGET);
    expect(acc.blocks[0].truncatedContent).toBe(true);
    expect(acc.blocks[0].content).toContain(TRUNCATION_NOTICE);
    expect(acc.blocks[0].content.split(literal)).toHaveLength(2);
  });

  it("merges normally without flagging anything under budget", () => {
    const acc = session([{ id: "msg-1", type: "text", content: "one " }]);
    mergeIncrementalBlocks(acc, [
      { id: "msg-2", type: "text", content: "two", parentToolUseId: null },
    ] as AgentBlockData[]);

    expect(acc.blocks[0].content).toBe("one two");
    expect(acc.blocks[0].truncatedContent).toBeUndefined();
  });
});

describe("applyToolCallUpdates", () => {
  it("clamps an oversized update as JSON so the renderers keep parsing it", () => {
    const blocks: AgentBlockData[] = [{ id: "t1", type: "tool_call", content: "{}" }];
    const args = JSON.stringify({ file_path: "/a.ts", content: "c".repeat(OVER_BUDGET) });

    const updated = applyToolCallUpdates(blocks, { t1: args });
    expect(updated).not.toBe(blocks);
    expect(updated[0].truncatedContent).toBe(true);
    expect(updated[0].content).toBe(updated[0].toolArgs);
    const parsed = JSON.parse(updated[0].toolArgs ?? "") as Record<string, unknown>;
    expect(parsed.file_path).toBe("/a.ts");
    expect(blocks[0].content).toBe("{}");
  });

  it("drops the hydrated full size once a revision replaces the content", () => {
    const blocks: AgentBlockData[] = [
      {
        id: "t1",
        type: "tool_call",
        content: "{}",
        truncatedContent: true,
        fullContentBytes: 70_000,
      },
    ];
    const updated = applyToolCallUpdates(blocks, { t1: '{"a":1}' });
    expect(updated[0].fullContentBytes).toBeUndefined();
  });

  it("reports no change when the content already matches", () => {
    const blocks: AgentBlockData[] = [
      { id: "t1", type: "tool_call", content: "same", toolArgs: "same" },
    ];
    expect(applyToolCallUpdates(blocks, { t1: "same" })).toBe(blocks);
    expect(blocks[0].truncatedContent).toBeUndefined();
  });

  it("matches a canonical update through messageDbId and applies server truncation", () => {
    const blocks: AgentBlockData[] = [
      { id: "live-tool", messageDbId: 9, type: "tool_call", content: "before" },
    ];

    const updated = applyToolCallUpdates(blocks, { "msg-9": "after" }, new Set(["msg-9"]));

    expect(updated[0]).toMatchObject({
      content: "after",
      toolArgs: "after",
      truncatedContent: true,
    });
  });

  it("promotes placeholder MCP toolName from incremental structured toolCallUpdates", () => {
    const blocks: AgentBlockData[] = [
      {
        id: "msg-50",
        type: "tool_call",
        toolName: "mcp__mcp__tool",
        content: '{"description":"MCP: tool"}',
        toolArgs: '{"description":"MCP: tool"}',
      },
      {
        id: "msg-51",
        type: "tool_call",
        toolName: "call_mcp_tool",
        content: "{}",
        toolArgs: "{}",
      },
    ];
    const largeHtml = `<div>${"x".repeat(70_000)}</div>`;
    const updated = applyToolCallUpdates(blocks, {
      "msg-50": JSON.stringify({
        server: "cadencr-project",
        tool: "project_visual_create",
        arguments: { html: largeHtml, title: "Resynced Visual" },
      }),
      "msg-51": JSON.stringify({
        server: "cadencr-workspace",
        tool: "workspace_list_projects",
        arguments: {},
      }),
    });

    expect(updated[0].toolName).toBe("mcp__cadencr-project__project_visual_create");
    expect(updated[1].toolName).toBe("mcp__cadencr-workspace__workspace_list_projects");
  });
});
