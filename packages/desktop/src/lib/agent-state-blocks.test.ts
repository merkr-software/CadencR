import { describe, expect, it } from "vitest";
import type { AgentBlock } from "@/api/generated";
import type { AgentBlockData } from "@/types/agent-block";
import { shouldGateFullContent } from "@/lib/agent-block-content";
import { BLOCK_CONTENT_MAX_CHARS, TRUNCATION_NOTICE } from "@/lib/block-content-budget";
import { applyToolCallUpdates, serverBlocksToAgentBlocks } from "./agent-state-blocks";

const OVER_BUDGET = BLOCK_CONTENT_MAX_CHARS + 1000;

const serverBlock = (overrides: Partial<AgentBlock> = {}): AgentBlock =>
  ({
    id: "msg-1",
    type: "text",
    content: "hello",
    parentToolUseId: null,
    ...overrides,
  }) as AgentBlock;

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

  it("sets taskComplete on Agent/Task tool_call blocks", () => {
    const blocks = serverBlocksToAgentBlocks([
      { id: "1", type: "tool_call", content: "{}", toolName: "Agent", toolUseId: "tu-1" },
      { id: "2", type: "text", content: "hello" },
      { id: "3", type: "tool_call", content: "{}", toolName: "Bash", toolUseId: "tu-2" },
    ] as never[]);
    expect(blocks[0].taskComplete).toBe(true);
    expect(blocks[1].taskComplete).toBeUndefined();
    expect(blocks[2].taskComplete).toBeUndefined();
  });

  it("preserves generated user-message origins from the server", () => {
    const blocks = serverBlocksToAgentBlocks([
      {
        id: "1",
        type: "user_message",
        content: "delegated",
        origin: {
          originKind: "session_generated",
          sourceSessionId: 123,
          sourceFeatureId: null,
          sourceProjectId: null,
          sourceMessageId: null,
          note: "helper",
          createdAt: null,
        },
      },
    ] as never[]);

    expect(blocks[0].origin?.originKind).toBe("session_generated");
    expect(blocks[0].origin?.sourceSessionId).toBe(123);
  });

  it("maps canonical UUID and numeric cursor for persisted user messages", () => {
    const blocks = serverBlocksToAgentBlocks([
      {
        id: "msg-42",
        messageUuid: "a48cc11a-8a72-47f7-8577-d5c533d7909c",
        type: "user_message",
        content: "hello",
      },
    ] as never[]);

    expect(blocks[0]).toMatchObject({
      messageDbId: 42,
      messageUuid: "a48cc11a-8a72-47f7-8577-d5c533d7909c",
    });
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
