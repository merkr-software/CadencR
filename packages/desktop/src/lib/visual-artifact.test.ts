import { describe, expect, it } from "vitest";
import type { AgentBlockData } from "@/types/agent-block";
import { buildToolResultMap } from "@/lib/tool-results";
import { findMcpResponse } from "@/lib/mcp-result";
import {
  drawsVisualInFull,
  EMPTY_VISUAL_CARRIER_INDEX,
  indexVisualCarriers,
  indexVisualCarriersIn,
  isOwnCardCarrier,
  isVisualArtifactCarrier,
  parseVisualArtifactResult,
  visualArtifactOf,
  visualCarrierIndexKey,
} from "./visual-artifact";

const CREATE = "mcp__cadencr-project__project_visual_create";
const EDIT = "mcp__cadencr-project__project_visual_edit";
const READ = "mcp__cadencr-project__project_visual_read";

function response(visualId: number, version: number, title = "Sales"): string {
  return JSON.stringify({ visual_id: visualId, version, title, bytes: 1200, next: "Edit it." });
}

/** Claude stores the MCP content array. */
function claudeResult(text: string): string {
  return JSON.stringify([{ type: "text", text }]);
}

function call(id: string, toolName = CREATE, extra: Partial<AgentBlockData> = {}): AgentBlockData {
  return { id, type: "tool_call", content: "", toolName, toolUseId: `tu-${id}`, ...extra };
}

function result(of: AgentBlockData, content: string, isError = false): AgentBlockData {
  return {
    id: `result-${of.id}`,
    type: "tool_result",
    content,
    isError,
    toolUseId: of.toolUseId,
    sourceToolName: of.toolName,
  };
}

describe("visual artifact carriers", () => {
  it("recognizes create and edit calls, not reads or other servers' tools", () => {
    expect(isVisualArtifactCarrier({ type: "tool_call", toolName: CREATE })).toBe(true);
    expect(isVisualArtifactCarrier({ type: "tool_call", toolName: EDIT })).toBe(true);
    // Codex namespaces MCP tools with underscores.
    expect(
      isVisualArtifactCarrier({
        type: "tool_call",
        toolName: "mcp__cadencr_project____project_visual_edit",
      }),
    ).toBe(true);
    expect(isVisualArtifactCarrier({ type: "tool_call", toolName: READ })).toBe(false);
    expect(isVisualArtifactCarrier({ type: "tool_result", toolName: CREATE })).toBe(false);
    expect(
      isVisualArtifactCarrier({ type: "tool_call", toolName: "mcp__other__project_visual_create" }),
    ).toBe(false);
    expect(isVisualArtifactCarrier({ type: "tool_call", toolName: "Bash" })).toBe(false);
  });

  it("keeps visuals as their own cards, beside agents", () => {
    const none = EMPTY_VISUAL_CARRIER_INDEX;
    expect(isOwnCardCarrier({ type: "tool_call", toolName: CREATE }, none)).toBe(true);
    expect(isOwnCardCarrier({ type: "tool_call", toolName: "Agent" }, none)).toBe(true);
    expect(isOwnCardCarrier({ type: "tool_call", toolName: READ }, none)).toBe(false);
  });

  it("gives a call that made no version no card of its own; a running or superseded one keeps it", () => {
    const visuals = new Map([
      ["tu-failed", "no-visual" as const],
      ["tu-old", "superseded" as const],
    ]);
    expect(isOwnCardCarrier(call("failed", EDIT), visuals)).toBe(false);
    expect(isOwnCardCarrier(call("old"), visuals)).toBe(true);
    expect(isOwnCardCarrier(call("running", EDIT), visuals)).toBe(true);
    // An agent's card never depends on the visual index.
    expect(isOwnCardCarrier(call("failed", "Agent"), visuals)).toBe(true);
  });
});

describe("parseVisualArtifactResult", () => {
  it("reads Claude's MCP content array", () => {
    expect(parseVisualArtifactResult(claudeResult(response(7, 2)))).toEqual({
      visualId: 7,
      version: 2,
      title: "Sales",
    });
  });

  it("reads Codex's whole MCP result", () => {
    const content = JSON.stringify({
      content: [{ type: "text", text: response(9, 1, "Latency") }],
      structuredContent: null,
      _meta: null,
    });
    expect(parseVisualArtifactResult(content)).toEqual({
      visualId: 9,
      version: 1,
      title: "Latency",
    });
  });

  it("reads a bare response", () => {
    expect(parseVisualArtifactResult(response(3, 4))?.version).toBe(4);
  });

  it("reads direct ACP tool_result JSON emitted by Antigravity call_mcp_tool", () => {
    const raw = JSON.stringify({
      visual_id: 2,
      version: 1,
      title: "Usage CadencR · Providers & Modèles (3 semaines)",
      bytes: 22830,
      next: "To change this visual, call project_visual_edit with visual_id=2 and base_version=1; never create it again.",
    });
    expect(parseVisualArtifactResult(raw)).toEqual({
      visualId: 2,
      version: 1,
      title: "Usage CadencR · Providers & Modèles (3 semaines)",
    });
  });

  it("returns null for an error message or a malformed response", () => {
    expect(parseVisualArtifactResult(claudeResult("old_text matches 2 places"))).toBeNull();
    expect(parseVisualArtifactResult("plain failure")).toBeNull();
    expect(parseVisualArtifactResult(undefined)).toBeNull();
    expect(
      parseVisualArtifactResult(JSON.stringify({ visual_id: "7", version: 1, title: "x" })),
    ).toBeNull();
    expect(parseVisualArtifactResult(JSON.stringify({ visual_id: 7, version: 1 }))).toBeNull();
  });

  it("finds the response through the shared MCP unwrapping", () => {
    const content = claudeResult(JSON.stringify({ featureId: 4 }));
    expect(findMcpResponse(content, (record) => "featureId" in record)).toEqual({ featureId: 4 });
    expect(findMcpResponse(content, (record) => "visual_id" in record)).toBeNull();
  });

  it("reads nothing from an error result, whatever it holds", () => {
    const create = call("a");
    expect(visualArtifactOf(result(create, claudeResult(response(1, 1)), true))).toBeNull();
    expect(visualArtifactOf(result(create, claudeResult(response(1, 1))))?.visualId).toBe(1);
  });
});

describe("indexVisualCarriers", () => {
  it("folds a version once a later call made a newer one", () => {
    const v1 = call("v1");
    const v2 = call("v2", EDIT);
    const blocks = [v1, result(v1, claudeResult(response(1, 1))), v2];
    const pending = indexVisualCarriers(blocks, buildToolResultMap(blocks));
    // A call still running replaces nothing yet.
    expect(pending.size).toBe(0);

    const answered = [...blocks, result(v2, claudeResult(response(1, 2)))];
    const index = indexVisualCarriers(answered, buildToolResultMap(answered));
    expect([...index]).toEqual([["tu-v1", "superseded"]]);
    expect(drawsVisualInFull(v1, index)).toBe(false);
    expect(drawsVisualInFull(v2, index)).toBe(true);
  });

  it("keeps the last good version when a later edit failed", () => {
    const v1 = call("v1");
    const bad = call("bad", EDIT);
    const blocks = [
      v1,
      result(v1, claudeResult(response(1, 1))),
      bad,
      result(bad, claudeResult("old_text is not unique"), true),
    ];
    const index = indexVisualCarriers(blocks, buildToolResultMap(blocks));
    expect([...index]).toEqual([["tu-bad", "no-visual"]]);
    expect(drawsVisualInFull(v1, index)).toBe(true);
    expect(drawsVisualInFull(bad, index)).toBe(false);
  });

  it("keeps each visual's own latest version, sub-agents' calls included", () => {
    const a1 = call("a1");
    const b1 = call("b1", CREATE, { parentToolUseId: "task-1" });
    const a2 = call("a2", EDIT);
    const blocks = [
      a1,
      result(a1, claudeResult(response(1, 1))),
      b1,
      result(b1, claudeResult(response(2, 1))),
      a2,
      result(a2, claudeResult(response(1, 2))),
    ];
    const index = indexVisualCarriers(blocks, buildToolResultMap(blocks));
    expect([...index]).toEqual([["tu-a1", "superseded"]]);
  });

  it("reads a sub-agent's calls nested in its call, as the live stream keeps them", () => {
    const v1 = call("v1");
    const inner = call("inner", EDIT, { parentToolUseId: "tu-task" });
    const innerResult = result(inner, claudeResult(response(1, 2)));
    const task = call("task", "Task", { childBlocks: [inner, innerResult] });
    const blocks = [v1, result(v1, claudeResult(response(1, 1))), task];
    // The store's result map holds nested results too.
    const results = buildToolResultMap(blocks);
    results.set("tu-inner", innerResult);
    expect([...indexVisualCarriers(blocks, results)]).toEqual([["tu-v1", "superseded"]]);
    expect([...indexVisualCarriersIn(blocks)]).toEqual([["tu-v1", "superseded"]]);
  });

  it("treats a block listed twice as the latest at its last place", () => {
    const v1 = call("v1");
    const v2 = call("v2", EDIT);
    const blocks = [
      v1,
      result(v1, claudeResult(response(1, 1))),
      v2,
      result(v2, claudeResult(response(1, 2))),
      v2,
    ];
    const index = indexVisualCarriers(blocks, buildToolResultMap(blocks));
    expect([...index]).toEqual([["tu-v1", "superseded"]]);
  });

  it("indexes a session's blocks from the results they hold", () => {
    const read = call("read", "Read");
    expect(indexVisualCarriersIn([read])).toBe(EMPTY_VISUAL_CARRIER_INDEX);
    const v1 = call("v1");
    const bad = call("bad", EDIT);
    const blocks = [
      read,
      v1,
      result(v1, claudeResult(response(1, 1))),
      bad,
      result(bad, claudeResult("old_text is not unique"), true),
    ];
    expect(indexVisualCarriersIn(blocks)).toEqual(
      indexVisualCarriers(blocks, buildToolResultMap(blocks)),
    );
    expect([...indexVisualCarriersIn(blocks)]).toEqual([["tu-bad", "no-visual"]]);
  });

  it("shares one empty index and keys indexes by their entries", () => {
    expect(indexVisualCarriers([], new Map())).toBe(EMPTY_VISUAL_CARRIER_INDEX);
    const first = new Map([["tu-1", "superseded" as const]]);
    const same = new Map([["tu-1", "superseded" as const]]);
    const other = new Map([["tu-1", "no-visual" as const]]);
    expect(visualCarrierIndexKey(first)).toBe(visualCarrierIndexKey(same));
    expect(visualCarrierIndexKey(first)).not.toBe(visualCarrierIndexKey(other));
  });
});
