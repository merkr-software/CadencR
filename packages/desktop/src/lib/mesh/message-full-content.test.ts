import { beforeEach, describe, expect, it, vi } from "vitest";
import { getGetMessageFullContentQueryKey } from "@/api/generated";
import { messageFullContentQuery } from "./message-full-content";

const { client, getMessageFullContent, requireMachineClient } = vi.hoisted(() => {
  const client = { get: vi.fn() };
  return {
    client,
    getMessageFullContent: vi.fn(),
    requireMachineClient: vi.fn(() => client),
  };
});
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  getMessageFullContent,
}));
vi.mock("@/lib/mesh/machine-registry", () => ({ requireMachineClient }));

describe("messageFullContentQuery", () => {
  beforeEach(() => {
    client.get.mockReset().mockResolvedValue({ content: "remote" });
    getMessageFullContent.mockReset().mockResolvedValue({ content: "local" });
    requireMachineClient.mockClear();
  });

  it("reads this machine's message with the generated key and fetch", async () => {
    const query = messageFullContentQuery(null, 7);
    const signal = new AbortController().signal;

    expect(query.queryKey).toEqual(getGetMessageFullContentQueryKey(7));
    await expect(query.queryFn({ signal })).resolves.toEqual({ content: "local" });
    expect(getMessageFullContent).toHaveBeenCalledWith(7, signal);
    expect(requireMachineClient).not.toHaveBeenCalled();
  });

  it("reads another machine's message there, cached apart", async () => {
    const query = messageFullContentQuery("node-b", 7);
    const signal = new AbortController().signal;

    expect(query.queryKey).toEqual(["mesh", "node-b", ...getGetMessageFullContentQueryKey(7)]);
    await expect(query.queryFn({ signal })).resolves.toEqual({ content: "remote" });
    expect(requireMachineClient).toHaveBeenCalledWith("node-b");
    expect(client.get).toHaveBeenCalledWith("/api/sessions/messages/7/full", { signal });
    expect(getMessageFullContent).not.toHaveBeenCalled();
  });
});
