import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { AgentBlockData } from "@/types/agent-block";
import { useStreamingBlockId } from "./useStreamingBlockId";

function block(id: string, type: AgentBlockData["type"]): AgentBlockData {
  return { id, type, content: id, isError: false };
}

const prompt = block("prompt", "user_message");
const reply = block("reply", "text");
const followUp = block("follow-up", "user_message");
const queued = block("queued", "user_message");
const grown = { ...reply, content: "reply, longer" };

function mount(blocks: AgentBlockData[], working: boolean) {
  return renderHook(({ blocks, working }) => useStreamingBlockId(blocks, working), {
    initialProps: { blocks, working },
  });
}

describe("useStreamingBlockId", () => {
  it("is the last block while the agent works, and none at rest", () => {
    const { result, rerender } = mount([prompt, reply], true);
    expect(result.current).toBe("reply");
    rerender({ blocks: [prompt, reply], working: false });
    expect(result.current).toBeNull();
  });

  it("stays on the growing reply when prompts wait under it", () => {
    const { result, rerender } = mount([prompt], false);
    rerender({ blocks: [prompt, reply], working: true });
    rerender({ blocks: [prompt, reply, followUp], working: true });
    expect(result.current).toBe("reply");
    rerender({ blocks: [prompt, reply, followUp, queued], working: true });
    expect(result.current).toBe("reply");
  });

  it("waits for the reply above a prompt to grow in a conversation opened mid-turn", () => {
    const { result, rerender } = mount([], true);
    // Its history lands: this reply may as well be the previous turn's.
    rerender({ blocks: [prompt, reply, followUp], working: true });
    expect(result.current).toBeNull();
    rerender({ blocks: [prompt, grown, followUp], working: true });
    expect(result.current).toBe("reply");
  });

  it("finds the reply again when it grows after a pause", () => {
    const { result, rerender } = mount([prompt, reply, followUp], true);
    // A question holds the turn, or its status lands after its blocks.
    rerender({ blocks: [prompt, reply, followUp], working: false });
    rerender({ blocks: [prompt, reply, followUp], working: true });
    expect(result.current).toBeNull();
    rerender({ blocks: [prompt, grown, followUp], working: true });
    expect(result.current).toBe("reply");
  });

  it("leaves the previous reply settled when a new turn starts", () => {
    const { result, rerender } = mount([prompt, reply], false);
    rerender({ blocks: [prompt, reply, followUp], working: true });
    expect(result.current).toBeNull();
    rerender({ blocks: [prompt, reply, followUp, block("next", "text")], working: true });
    expect(result.current).toBe("next");
    rerender({ blocks: [prompt, reply, followUp, block("next", "text"), queued], working: true });
    expect(result.current).toBe("next");
  });

  it("leaves the previous reply settled when the prompt lands before the agent works", () => {
    const { result, rerender } = mount([prompt, reply, followUp], false);
    rerender({ blocks: [prompt, reply, followUp], working: true });
    expect(result.current).toBeNull();
  });

  it("is none while a first prompt has no reply", () => {
    expect(mount([prompt], true).result.current).toBeNull();
    expect(mount([], true).result.current).toBeNull();
  });
});
