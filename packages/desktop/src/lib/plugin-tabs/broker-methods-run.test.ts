import { describe, expect, it, vi } from "vitest";

import { brokerCapabilities } from "./broker-capabilities";
import type { PluginHttpRequest } from "./broker-http";
import { RUN_METHODS } from "./broker-methods-run";
import type { BrokerRuntime } from "./broker-runtime";

const WIRE = {
  id: "p 1",
  program: "aws",
  args: ["ssm", "start-session"],
  pid: 42,
  state: "running",
  started_at: "2026-12-24T08:00:00Z",
  output: ["Port 5432 opened"],
};
const PROCESS = {
  id: "p 1",
  program: "aws",
  args: ["ssm", "start-session"],
  pid: 42,
  state: "running",
  startedAt: "2026-12-24T08:00:00Z",
  endedAt: null,
  endReason: null,
  exitCode: null,
  output: ["Port 5432 opened"],
};

function setup(answer: unknown, keepsCommandsRunning = true) {
  const sendOk = vi.fn(
    async (_request: PluginHttpRequest) =>
      new Response(answer === null ? null : JSON.stringify(answer), {
        status: answer === null ? 204 : 200,
      }),
  );
  const runtime = {
    plugin: { hasCommands: true, keepsCommandsRunning },
    http: { sendOk },
    grant: { get: async () => ({ scopes: [] }) },
    page: null,
  } as unknown as BrokerRuntime;
  return {
    sendOk,
    runtime,
    call: (method: string, params: unknown) => RUN_METHODS[method](params, runtime),
  };
}

describe("long-running commands of a page", () => {
  it("starts one under the page's token and answers in the SDK's shape", async () => {
    const { call, sendOk } = setup(WIRE);
    const outcome = await call("exec.start", { program: "aws", args: ["ssm", "start-session"] });
    expect(outcome.result).toEqual(PROCESS);
    expect(sendOk).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        path: "/api/plugin-tabs/self/processes",
        body: JSON.stringify({ program: "aws", args: ["ssm", "start-session"] }),
      }),
    );
  });

  it("lists running and ended ones", async () => {
    const ended = {
      ...WIRE,
      state: "exited",
      ended_at: "2026-12-24T09:00:00Z",
      end_reason: "exited",
      exit_code: 255,
    };
    const { call } = setup([WIRE, ended]);
    expect((await call("exec.list", {})).result).toEqual([
      PROCESS,
      {
        ...PROCESS,
        state: "exited",
        endedAt: "2026-12-24T09:00:00Z",
        endReason: "exited",
        exitCode: 255,
      },
    ]);
  });

  it("stops one by its id, never by a path the page wrote", async () => {
    const { call, sendOk } = setup(null);
    expect((await call("exec.stop", { id: "../exec" })).result).toBeNull();
    expect(sendOk).toHaveBeenCalledWith({
      method: "DELETE",
      path: "/api/plugin-tabs/self/processes/..%2Fexec",
    });
  });

  it("refuses malformed requests and answers", async () => {
    const { call, sendOk } = setup([{ id: 1 }]);
    await expect(call("exec.start", { program: 1 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(call("exec.stop", {})).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(sendOk).not.toHaveBeenCalled();
    await expect(call("exec.list", {})).rejects.toMatchObject({ code: "HOST_ERROR" });
  });

  it.each([true, false])("is offered only when declared: %s", async (declared) => {
    const { runtime } = setup(null, declared);
    const capabilities = await brokerCapabilities(runtime, false);
    expect(capabilities).toContain("exec.run");
    expect(capabilities.includes("exec.start")).toBe(declared);
    expect(capabilities.includes("exec.list")).toBe(declared);
    expect(capabilities.includes("exec.stop")).toBe(declared);
  });
});
