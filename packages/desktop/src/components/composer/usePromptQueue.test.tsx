import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { QueuedPrompt } from "@/api/generated";
import { createTestQueryClient } from "@/test-utils";
import { usePromptQueue } from "./usePromptQueue";

const client = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));
vi.mock("@/lib/mesh/machine-registry", () => ({
  requireMachineClient: () => client,
  getMachineClient: () => client,
}));
const toasts = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: toasts }));

const TARGET = { kind: "machine", nodeId: "node-b", sessionId: 31 } as const;
const QUEUED = { id: 4, content: "after this turn" } as unknown as QueuedPrompt;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={createTestQueryClient()}>{children}</QueryClientProvider>;
}

describe("usePromptQueue on another machine", () => {
  beforeEach(() => {
    client.get.mockReset().mockResolvedValue([QUEUED]);
    client.post.mockReset();
    toasts.error.mockReset();
  });

  it("lists the queue through that machine's client", async () => {
    const { result } = renderHook(() => usePromptQueue(TARGET), { wrapper });

    expect(result.current.available).toBe(true);
    await waitFor(() => expect(result.current.items).toEqual([QUEUED]));
    expect(client.get).toHaveBeenCalledWith("/api/sessions/31/prompt-queue", {
      signal: expect.any(AbortSignal),
    });
  });

  it("rejects a refused enqueue without a toast: the composer owns that intent", async () => {
    client.post.mockRejectedValue(new Error("machine offline"));
    const { result } = renderHook(() => usePromptQueue(TARGET), { wrapper });

    await act(async () => {
      await expect(result.current.enqueue("hello", "uuid-1")).rejects.toThrow();
    });
    expect(client.post).toHaveBeenCalledWith("/api/sessions/31/prompt-queue", {
      content: "hello",
      message_uuid: "uuid-1",
    });
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("is unavailable without a target", () => {
    const { result } = renderHook(() => usePromptQueue(null), { wrapper });
    expect(result.current.available).toBe(false);
    expect(result.current.items).toEqual([]);
  });
});
