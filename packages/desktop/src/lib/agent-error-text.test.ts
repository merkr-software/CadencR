import { describe, expect, it } from "vitest";
import { agentErrorMessage, isOpaqueErrorMessage } from "./agent-error-text";

// Texts taken from errors real conversations stored.
describe("agentErrorMessage", () => {
  it.each([
    [
      "Claude Code ended the turn with an error (success): You've hit your 5-hour limit · resets 1:50pm (Europe/Paris) [stop reason: stop_sequence]",
      "You've hit your 5-hour limit · resets 1:50pm (Europe/Paris)",
    ],
    ["Claude Code ended the turn with an error (error_during_execution).", ""],
    [
      "session/prompt failed: ACP returned error -32603: Internal error: This request requires more credits, or fewer max_tokens.\n\nDiagnostics saved to: /Users/me/.cadencr/diagnostics/session-1-2.log",
      "This request requires more credits, or fewer max_tokens.",
    ],
    ["session/prompt failed: ACP returned error -32603: Internal error", "Internal error"],
    [
      "app-server returned error -32600: cannot steer a compact turn",
      "cannot steer a compact turn",
    ],
    [
      "CLI process exited with code Some(143):  \n\nDiagnostics saved to: /Users/me/.cadencr/diagnostics/session-1-2.log",
      "CLI process exited with code 143",
    ],
    [
      'Claude Code sent a message Cadencr doesn\'t recognize yet (type: "x"). Raw payload:\n{\n  "type": "x"\n}',
      'Claude Code sent a message Cadencr doesn\'t recognize yet (type: "x").',
    ],
    // Codex and OpenCode, as their CLIs really worded a refused request.
    [
      "unexpected status 402 Payment Required: This request requires more credits, or fewer max_tokens., url: https://api.openai.com/v1/responses, request id: req_1",
      "402 Payment Required: This request requires more credits, or fewer max_tokens.",
    ],
    [
      "unexpected status 502 Bad Gateway: <html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center></body></html>, url: https://api.openai.com/v1/responses",
      "502 Bad Gateway",
    ],
    [
      "<!DOCTYPE html>\n<html><head><title>503 Service Unavailable</title></head></html>",
      "503 Service Unavailable",
    ],
    [
      '{"detail":"The \'gpt-x\' model is not supported when using Codex with a ChatGPT account."}',
      "The 'gpt-x' model is not supported when using Codex with a ChatGPT account.",
    ],
    [
      'session/prompt failed: ACP returned error -32603: Internal error: Bad Request: {"detail":"The \'gpt-x\' model is not supported."}',
      "Bad Request: The 'gpt-x' model is not supported.",
    ],
    [
      'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"messages: too short"},"request_id":"req_1"}',
      "API Error: 400 messages: too short",
    ],
  ])("takes the framing off %j", (content, message) => {
    expect(agentErrorMessage(content)).toBe(message);
  });

  it.each([
    "Selected model is at capacity. Please try a different model.",
    "git worktree add failed: Git command error: fatal: could not open '.git/worktrees/x/gitdir'",
    'Unexpected token in {"a": }',
    'Refused: {"code":12}',
    `Unexpected token '<', "<html><head>"... is not valid JSON`,
    "Branch 'main' is checked out in the project folder, so a separate worktree can't be created for it.",
  ])("leaves %j as is", (content) => {
    expect(agentErrorMessage(content)).toBe(content);
  });
});

// It also reads the reply above an error, whole, on every streamed frame.
it("reads a long text full of blanks without backtracking", () => {
  const table = `| a${" ".repeat(20_000)}| b |\n`.repeat(20);
  const start = performance.now();
  agentErrorMessage(table);
  expect(performance.now() - start).toBeLessThan(200);
});

describe("isOpaqueErrorMessage", () => {
  it("tells a state dump from a sentence", () => {
    expect(
      isOpaqueErrorMessage(
        "[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use",
      ),
    ).toBe(true);
    expect(isOpaqueErrorMessage("Internal error")).toBe(true);
    expect(isOpaqueErrorMessage("[retry=2] The API server is down")).toBe(false);
    expect(isOpaqueErrorMessage("workspace routing discovery failed")).toBe(false);
  });
});
