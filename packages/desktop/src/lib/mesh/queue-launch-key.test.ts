// @vitest-environment happy-dom
import { AxiosError } from "axios";
import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ enqueueLaunch: vi.fn() }));
vi.mock("@/api/generated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/generated")>()),
  enqueueLaunch: api.enqueueLaunch,
}));
vi.mock("./launch-on-machine", () => ({ dropLocalPlaceholder: vi.fn(async () => undefined) }));

const { queueOnMachine } = await import("./queue-launch");

const PAYLOAD = {
  text: "Fix it",
  choice: { backendMode: "new", baseBranch: null },
  selection: null,
  settings: { permissionMode: "default", accessMode: "default", thinkingEffort: undefined },
} as const;
const context = () => ({
  featureId: 12,
  projectId: 4,
  machineName: "Bravo",
  queryClient: new QueryClient(),
});
const lost = () => new AxiosError("Network Error", "ERR_NETWORK");
const uuidsSent = () =>
  api.enqueueLaunch.mock.calls.map(([request]) => (request as { uuid: string }).uuid);

beforeEach(() => {
  localStorage.clear();
  api.enqueueLaunch.mockReset();
});

describe("queueOnMachine", () => {
  it("repeats a request whose answer was lost under the same uuid", async () => {
    api.enqueueLaunch.mockRejectedValueOnce(lost()).mockResolvedValue({ uuid: "q" });
    await queueOnMachine("node-b", { ...PAYLOAD }, context());
    const [first, second] = uuidsSent();
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).toBe(first);
  });

  it("keeps the uuid for the next Send after a failure, and a new one after a success", async () => {
    api.enqueueLaunch.mockRejectedValue(lost());
    await expect(queueOnMachine("node-b", { ...PAYLOAD }, context())).rejects.toBeDefined();
    api.enqueueLaunch.mockResolvedValue({ uuid: "q" });
    await queueOnMachine("node-b", { ...PAYLOAD }, context());
    await queueOnMachine("node-b", { ...PAYLOAD }, context());
    const sent = uuidsSent();
    expect(new Set(sent.slice(0, 3)).size).toBe(1);
    expect(sent[3]).not.toBe(sent[0]);
  });

  it("gives a launch to another machine its own uuid after an unanswered one", async () => {
    api.enqueueLaunch.mockRejectedValue(lost());
    await expect(queueOnMachine("node-b", { ...PAYLOAD }, context())).rejects.toBeDefined();
    api.enqueueLaunch.mockResolvedValue({ uuid: "q" });
    await queueOnMachine("node-c", { ...PAYLOAD }, context());
    const sent = uuidsSent();
    expect(sent.at(-1)).not.toBe(sent[0]);
  });

  it("does not repeat a refusal", async () => {
    api.enqueueLaunch.mockRejectedValue(
      new AxiosError("refused", "409", undefined, undefined, {
        status: 409,
        statusText: "",
        headers: {},
        config: { headers: {} } as never,
        data: { code: "PROJECT_NO_ORIGIN" },
      }),
    );
    await expect(queueOnMachine("node-b", { ...PAYLOAD }, context())).rejects.toBeDefined();
    expect(api.enqueueLaunch).toHaveBeenCalledTimes(1);
  });
});
