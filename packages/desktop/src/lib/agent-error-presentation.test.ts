import { describe, expect, it } from "vitest";
import { presentAgentError } from "./agent-error-presentation";

describe("presentAgentError", () => {
  // The provider names the problem better than any title of ours.
  it.each([
    [
      "Claude Code ended the turn with an error (success): You've hit your weekly limit · resets 10am (Europe/Paris) [stop reason: stop_sequence]",
      "You've hit your weekly limit · resets 10am (Europe/Paris)",
      ["continue", "switchModel"],
    ],
    [
      "Selected model is at capacity. Please try a different model.",
      "Selected model is at capacity. Please try a different model.",
      ["continue", "switchModel"],
    ],
    ["API Error: 529 overloaded", "API Error: 529 overloaded", ["continue", "switchModel"]],
    [
      "This request was blocked by our safety systems. Reason: Potentially unintended activity.",
      "This request was blocked by our safety systems. Reason: Potentially unintended activity.",
      ["continue"],
    ],
  ])("leads with the provider's words: %s", (content, title, actions) => {
    expect(presentAgentError("ERROR_DURING_EXECUTION", content)).toEqual({ title, actions });
  });

  // Worded by the real Codex, OpenCode and Antigravity CLIs.
  it.each([
    ["We’re currently experiencing high demand, which may cause temporary errors.", true],
    [
      "You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at 2:02 PM.",
      true,
    ],
    ["exceeded retry limit, last status: 429 Too Many Requests. Try again later.", true],
    ["The model `gpt-5.9` does not exist or you do not have access to it.", true],
    ['{"detail":"The \'gpt-x\' model is not supported when using Codex."}', true],
    ["Credit balance is too low", true],
    [
      "session/prompt failed: ACP returned error -32603: You have exhausted your quota on this model.",
      true,
    ],
    ["stream disconnected before completion: error sending request", false],
    ["This content was flagged for possible cybersecurity risk.", false],
  ])("offers another model only when one may answer: %s", (content, switchModel) => {
    const { hint, actions } = presentAgentError(undefined, content);
    expect(hint).toBeUndefined();
    expect(actions).toEqual(switchModel ? ["continue", "switchModel"] : ["continue"]);
  });

  it.each([
    "Codex ran out of room in the model's context window. Start a new thread or clear earlier history before retrying.",
    "session/prompt failed: ACP returned error -32603: Internal error: Session too large to compact - context exceeds model limit even after stripping media",
    "Authentication required. Sign in with `agy acp --login` in a terminal, then retry.",
  ])("does not repeat a next step the message gives: %s", (content) => {
    expect(presentAgentError(undefined, content).hint).toBeUndefined();
  });

  it("adds a next step the message does not give", () => {
    const signedOut = presentAgentError("AGENT_ERROR", "Invalid API key · Please run /login");
    expect(signedOut.title).toBe("Invalid API key · Please run /login");
    expect(signedOut.hint).toMatch(/^Sign in with the provider's CLI/);
    const tooLong = presentAgentError("AGENT_ERROR", "prompt is too long: 210000 tokens");
    expect(tooLong.hint).toMatch(/^Compact the conversation/);
    expect(tooLong.actions).toEqual(["switchModel"]);
  });

  it.each([
    ["Claude Code ended the turn with an error (error_during_execution).", undefined],
    [
      "[ede_diagnostic] result_type=user stop_reason=tool_use",
      "[ede_diagnostic] result_type=user stop_reason=tool_use",
    ],
  ])("titles a message that says nothing: %s", (content, cause) => {
    expect(presentAgentError(undefined, content)).toEqual({
      title: "The agent hit an error and ended its turn",
      cause,
      actions: ["continue"],
    });
  });

  // A stored error keeps no code: its text alone must frame it the same way.
  it.each([
    ["AGENT_STOPPED", "The agent stopped unexpectedly before finishing its turn.", undefined],
    [undefined, "The agent stopped unexpectedly before finishing its turn.", undefined],
    [undefined, "Codex app-server exited", "Codex app-server exited"],
    [undefined, "I/O error: Broken pipe (os error 32)", "I/O error: Broken pipe (os error 32)"],
    [undefined, "stream failed: io error: Broken pipe", "stream failed: io error: Broken pipe"],
  ])("says the process stopped for %s / %s", (code, content, cause) => {
    const presentation = presentAgentError(code, content);
    expect(presentation.title).toBe("The agent process stopped unexpectedly");
    expect(presentation.cause).toBe(cause);
  });

  it.each([
    'request failed: Post "https://api.example.com/v1": write: broken pipe',
    "stream disconnected before completion: IO error: Broken pipe (os error 32)",
  ])("does not blame the process for a connection it lost: %s", (content) => {
    expect(presentAgentError(undefined, content).title).toBe(content);
  });

  // Found in QA: a failed Codex fork read as an overload because the
  // app-server's "unknown variant" error lists `account/rateLimits/read`.
  it.each([
    [
      "BRANCH_SURGERY_FAILED",
      "The conversation couldn't be branched: transcript surgery failed: Codex app-server branching failed: app-server returned error -32600: Invalid request: unknown variant `thread/rollback`, expected one of `initialize`, `account/rateLimits/read`",
      "The conversation couldn't be rewound or forked",
    ],
    ["AGENT_STOPPED", "stderr: 429 Too Many Requests", "The agent process stopped unexpectedly"],
    [
      "PROVIDER_REQUEST_REJECTED",
      "Codex app-server returned error -32600: Invalid request: unknown variant `account/rateLimits/read`",
      "The agent's CLI rejected a request from Cadencr",
    ],
    [
      undefined, // The same row, read back from the database.
      "Codex app-server returned error -32600: Invalid request: unknown variant `account/rateLimits/read`",
      "The agent's CLI rejected a request from Cadencr",
    ],
  ])("never frames a classified %s error from its wording", (code, content, title) => {
    const presentation = presentAgentError(code, content);
    expect(presentation.title).toBe(title);
    expect(presentation.cause).toBeTruthy();
    expect(presentation.actions).not.toContain("switchModel");
  });

  // Found in QA: an unreadable project settings file showed "ended its turn"
  // and a Continue button on a conversation that never had a turn.
  it("frames an unreadable setting as a settings error, not a turn to continue", () => {
    const content = "Cadencr could not read the settings file /p/qa.settings.json: Is a directory";
    const presentation = presentAgentError("SETTINGS_READ_FAILED", content);
    expect(presentation.title).toBe("Cadencr couldn't read a setting this conversation needs");
    expect(presentation.hint).not.toMatch(/turn/i);
    expect(presentation.actions).toEqual(["openSettings"]);
    expect(presentation.cause).toBe(content);
    // The link opens global Settings; a project's settings live in its menu.
    expect(presentation.hint).toMatch(/Project Settings in its sidebar menu/);
  });
});
