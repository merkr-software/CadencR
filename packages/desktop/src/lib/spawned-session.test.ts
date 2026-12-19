import { describe, expect, it } from "vitest";
import {
  isAgentCardCarrier,
  isSpawnedSessionCarrier,
  parseSpawnRequest,
  parseRemoteSpawnResult,
  parseSpawnResult,
} from "./spawned-session";
import { mcpResultText } from "./mcp-result";

const SPAWN_TOOL = "mcp__cadencr-project__project_spawn_session";
const RESPONSE = JSON.stringify({
  featureId: 2658,
  sessionId: 4167,
  messageId: 2684814,
  project: { id: 3, name: "epay-main", path: "/repos/epay" },
  crossProject: true,
});

describe("spawned session carriers", () => {
  it("recognizes the project spawn tool, not other project tools", () => {
    expect(isSpawnedSessionCarrier({ type: "tool_call", toolName: SPAWN_TOOL })).toBe(true);
    expect(isSpawnedSessionCarrier({ type: "tool_result", toolName: SPAWN_TOOL })).toBe(false);
    expect(
      isSpawnedSessionCarrier({
        type: "tool_call",
        toolName: "mcp__cadencr-project__project_send_session_message",
      }),
    ).toBe(false);
  });

  it("treats provider sub-agents and spawned conversations as agent cards", () => {
    expect(isAgentCardCarrier({ type: "tool_call", toolName: "Agent" })).toBe(true);
    expect(isAgentCardCarrier({ type: "tool_call", toolName: SPAWN_TOOL })).toBe(true);
    expect(isAgentCardCarrier({ type: "tool_call", toolName: "Bash" })).toBe(false);
  });
});

describe("parseSpawnRequest", () => {
  it("reads Claude's flat arguments", () => {
    const request = parseSpawnRequest(
      SPAWN_TOOL,
      JSON.stringify({ title: "Review", provider: "codex_cli", model: "gpt-6.1-sol" }),
    );
    expect(request).toMatchObject({ title: "Review", provider: "codex_cli", model: "gpt-6.1-sol" });
  });

  it("reads Codex's nested MCP call arguments", () => {
    const request = parseSpawnRequest(
      SPAWN_TOOL,
      JSON.stringify({
        server: "cadencr-project",
        tool: "project_spawn_session",
        status: "inProgress",
        arguments: { title: "Fix #351", provider: "claude_code", thinking_level: "high" },
      }),
    );
    expect(request).toMatchObject({
      title: "Fix #351",
      provider: "claude_code",
      model: null,
      thinkingLevel: "high",
    });
  });

  it("reads unwrapped ACP structured MCP arguments even with synthetic wrapper description", () => {
    const request = parseSpawnRequest(
      SPAWN_TOOL,
      JSON.stringify({
        server: "cadencr-project",
        tool: "project_spawn_session",
        description: "MCP Tool project_spawn_session",
        arguments: {
          title: "Investigate visual rendering",
          provider: "antigravity",
          model: "gemini-4-neon",
          thinking_level: "high",
          initial_message: "Check session 4707",
        },
      }),
    );
    expect(request).toEqual({
      title: "Investigate visual rendering",
      provider: "antigravity",
      model: "gemini-4-neon",
      thinkingLevel: "high",
      initialMessage: "Check session 4707",
    });
  });
});

describe("parseSpawnResult", () => {
  it("reads Claude's MCP content array", () => {
    const result = parseSpawnResult(JSON.stringify([{ type: "text", text: RESPONSE }]));
    expect(result).toEqual({
      featureId: 2658,
      sessionId: 4167,
      projectId: 3,
      projectName: "epay-main",
      crossProject: true,
      dispatchError: null,
    });
  });

  it("reads Codex's whole MCP result", () => {
    const content = JSON.stringify({
      content: [{ type: "text", text: RESPONSE }],
      structuredContent: null,
      _meta: null,
    });
    expect(parseSpawnResult(content)?.featureId).toBe(2658);
  });

  it("reads a bare response and its dispatch error", () => {
    const content = JSON.stringify({ featureId: 7, sessionId: 8, dispatchError: "busy" });
    expect(parseSpawnResult(content)).toMatchObject({ featureId: 7, dispatchError: "busy" });
  });

  it("returns null for an error message", () => {
    const content = JSON.stringify([{ type: "text", text: "Unknown provider: foo" }]);
    expect(parseSpawnResult(content)).toBeNull();
    expect(parseSpawnResult("plain failure")).toBeNull();
    expect(mcpResultText(content)).toBe("Unknown provider: foo");
    expect(mcpResultText("plain failure")).toBe("plain failure");
  });
});

describe("parseRemoteSpawnResult", () => {
  it("reads a conversation started on another machine, and only that", () => {
    const text = JSON.stringify({
      node_id: "n1",
      machine_name: "Linux box",
      session_uuid: "s1",
      conversation_uuid: "c1",
      remote_feature_id: 4,
      followed: true,
    });
    const content = JSON.stringify([{ type: "text", text }]);
    expect(parseRemoteSpawnResult(content)).toEqual({
      nodeId: "n1",
      machineName: "Linux box",
      sessionUuid: "s1",
      followed: true,
      conversationUuid: "c1",
      dispatchError: null,
    });
    expect(parseSpawnResult(content)).toBeNull();
    expect(parseRemoteSpawnResult(JSON.stringify({ featureId: 7, sessionId: 8 }))).toBeNull();
  });
});
