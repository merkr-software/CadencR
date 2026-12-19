import { afterEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/queryClient";
import { invalidateMachinePromptQueue, machinePromptQueueKey } from "./machine-prompt-queue";

describe("machinePromptQueueKey", () => {
  it("scopes a session's queue, and all of them, to their machine", () => {
    expect(machinePromptQueueKey("node-b", 31)).toEqual(["mesh", "node-b", "prompt-queue", 31]);
    expect(machinePromptQueueKey("node-b")).toEqual(["mesh", "node-b", "prompt-queue"]);
  });
});

describe("invalidateMachinePromptQueue", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("re-fetches one session's queue, or the machine's whole set after a lag", () => {
    const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue(undefined);
    invalidateMachinePromptQueue("node-b", 31);
    invalidateMachinePromptQueue("node-b", undefined);
    expect(invalidate.mock.calls).toEqual([
      [{ queryKey: ["mesh", "node-b", "prompt-queue", 31] }],
      [{ queryKey: ["mesh", "node-b", "prompt-queue"] }],
    ]);
  });
});
