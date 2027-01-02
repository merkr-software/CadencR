import { describe, expect, it } from "vitest";
import type { AgentBlockData } from "@/types/agent-block";
import { uiI18n } from "@/lib/i18n/ui";
import {
  continuationCause,
  hasSenderTab,
  interruptedToolResultText,
  isPrAutopilotMessage,
} from "./agent-message-origin";

function generated(type: AgentBlockData["type"], note: string): AgentBlockData {
  return {
    id: note,
    type,
    content: "continue",
    origin: { originKind: "system_generated", note } as AgentBlockData["origin"],
  };
}

describe("continuationCause", () => {
  it("names why Cadencr resumed the conversation", () => {
    expect(continuationCause(generated("user_message", "restart_continuation"))).toBe("restart");
    expect(continuationCause(generated("user_message", "agent_exit_continuation"))).toBe(
      "agentExit",
    );
    expect(continuationCause(generated("user_message", "provider_retry_continuation"))).toBe(
      "providerRetry",
    );
  });

  it("is null for the person's words and other generated messages", () => {
    expect(continuationCause({ id: "u", type: "user_message", content: "go on" })).toBeNull();
    expect(continuationCause(generated("user_message", "ui_submission"))).toBeNull();
    expect(continuationCause(generated("tool_result", "agent_exit_continuation"))).toBeNull();
  });

  it("gives every automatic resume its own divider instead of a user bubble", () => {
    expect(hasSenderTab(generated("user_message", "agent_exit_continuation"))).toBe(true);
    expect(hasSenderTab(generated("user_message", "provider_retry_continuation"))).toBe(true);
  });
});

describe("isPrAutopilotMessage", () => {
  it("tells the automatic repair from the person's words, with a sender tab of its own", () => {
    const sent = generated("user_message", "pr_autopilot");
    expect(isPrAutopilotMessage(sent)).toBe(true);
    expect(hasSenderTab(sent)).toBe(true);
    expect(continuationCause(sent)).toBeNull();
    expect(isPrAutopilotMessage({ id: "u", type: "user_message", content: "fix CI" })).toBe(false);
  });
});

describe("interruptedToolResultText", () => {
  it("words a tool call cut off by the agent's own death", () => {
    const block = { ...generated("tool_result", "tool_interrupted_by_agent_exit"), isError: true };
    expect(interruptedToolResultText(block, uiI18n.getFixedT("en-US", "ui"))).toBe(
      "Interrupted: the agent process ended before this finished.",
    );
  });
});
