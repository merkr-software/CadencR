import { beforeEach, describe, expect, it, vi } from "vitest";
import { getListSessionPromptQueueQueryKey } from "@/api/generated";
import { queryClient } from "@/lib/queryClient";
import { remoteSessionId } from "@/stores/ws-session-targets";
import { promptQueueTargetFor, promptQueueTransport } from "./prompt-queue";

const client = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));
const requireMachineClient = vi.hoisted(() => vi.fn());
vi.mock("@/lib/mesh/machine-registry", () => ({
  requireMachineClient,
  getMachineClient: () => null,
}));

const NODE = "node-b";

describe("promptQueueTargetFor", () => {
  it("targets the machine's own session for a conversation of another machine", () => {
    const ws = remoteSessionId(NODE, 12);
    expect(ws).toBe("ws-remote-node-b-12");
    expect(promptQueueTargetFor(ws, 5, 31)).toEqual({
      kind: "machine",
      nodeId: NODE,
      sessionId: 31,
    });
    expect(promptQueueTargetFor(ws, 5, undefined)).toBeNull();
  });

  it("targets this machine's session otherwise", () => {
    expect(promptQueueTargetFor("ws-feature-12", 5, 31)).toEqual({ kind: "local", sessionId: 5 });
    expect(promptQueueTargetFor(undefined, 5, undefined)).toEqual({ kind: "local", sessionId: 5 });
    expect(promptQueueTargetFor("ws-feature-12", undefined, 31)).toBeNull();
  });
});

describe("promptQueueTransport", () => {
  beforeEach(() => {
    for (const spy of Object.values(client)) spy.mockReset().mockResolvedValue({ ok: true });
    requireMachineClient.mockReset().mockReturnValue(client);
  });

  it("keys this machine's queue with the generated key", () => {
    const transport = promptQueueTransport({ kind: "local", sessionId: 5 });
    expect(transport.queryKey).toEqual(getListSessionPromptQueueQueryKey(5));
  });

  it("reads and changes another machine's queue through that machine's client", async () => {
    const transport = promptQueueTransport({ kind: "machine", nodeId: NODE, sessionId: 31 });
    expect(transport.queryKey).toEqual(["mesh", NODE, "prompt-queue", 31]);
    const signal = new AbortController().signal;

    await transport.list(signal);
    await transport.enqueue("hello", "uuid-1");
    await transport.update(4, "edited");
    await transport.remove(4);
    await transport.sendNow(4);

    expect(requireMachineClient).toHaveBeenCalledWith(NODE);
    expect(client.get).toHaveBeenCalledWith("/api/sessions/31/prompt-queue", { signal });
    expect(client.post).toHaveBeenNthCalledWith(1, "/api/sessions/31/prompt-queue", {
      content: "hello",
      message_uuid: "uuid-1",
    });
    expect(client.patch).toHaveBeenCalledWith("/api/sessions/31/prompt-queue/4", {
      content: "edited",
    });
    expect(client.delete).toHaveBeenCalledWith("/api/sessions/31/prompt-queue/4");
    expect(client.post).toHaveBeenNthCalledWith(2, "/api/sessions/31/prompt-queue/4/send", {});
  });

  it("invalidates only that machine's session queue", () => {
    const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue(undefined);
    promptQueueTransport({ kind: "machine", nodeId: NODE, sessionId: 31 }).invalidate();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["mesh", NODE, "prompt-queue", 31] });
    invalidate.mockRestore();
  });

  it("surfaces a machine that has no client", () => {
    requireMachineClient.mockImplementation(() => {
      throw new Error("offline");
    });
    const transport = promptQueueTransport({ kind: "machine", nodeId: NODE, sessionId: 31 });
    expect(() => transport.enqueue("hello", "uuid-1")).toThrow("offline");
  });
});
