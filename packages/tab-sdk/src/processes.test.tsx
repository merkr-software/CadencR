import { act, cleanup, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ExecProcess } from "./protocol.js";
import { CadencrProvider, useProcesses } from "./react.js";
import { connected, flush } from "./test-utils.js";
import { createTestHost } from "./testing/index.js";

const PAGE = { surface: { kind: "page", instanceId: "page-1" } } as const;

function tunnel(id: string, changes: Partial<ExecProcess> = {}): ExecProcess {
  return {
    id,
    program: "aws",
    args: ["ssm", "start-session"],
    pid: 42,
    state: "running",
    startedAt: "2026-12-24T08:00:00Z",
    endedAt: null,
    endReason: null,
    exitCode: null,
    output: [],
    ...changes,
  };
}

describe("exec long-running commands", () => {
  it("starts a command, finds it in the list and stops it", async () => {
    const { host, client } = await connected(PAGE);
    host.handle("exec.start", ({ program, args = [] }) => {
      const started = tunnel("p1", { program, args });
      host.setProcesses([started]);
      return started;
    });
    const started = await client.exec.start("aws", ["ssm", "start-session"]);
    expect(await client.exec.list()).toEqual([started]);
    await client.exec.stop(started.id);
    expect((await client.exec.list())[0]).toMatchObject({
      state: "exited",
      endReason: "stopped_by_page",
    });
    await expect(client.exec.stop("nope")).rejects.toMatchObject({
      code: "PLUGIN_PROCESS_NOT_FOUND",
    });
    client.close();
    host.close();
  });

  it("hears of its own stop", async () => {
    const { host, client } = await connected({ ...PAGE, processes: [tunnel("p1")] });
    const listener = vi.fn<(processes: ExecProcess[]) => void>();
    const stopWatching = client.exec.watch(listener);
    await vi.waitFor(() => expect(listener).toHaveBeenCalled());
    await client.exec.stop("p1");
    await vi.waitFor(() =>
      expect(listener.mock.lastCall?.[0][0]).toMatchObject({
        state: "exited",
        endReason: "stopped_by_page",
        endedAt: expect.any(String),
      }),
    );
    stopWatching();
    client.close();
    host.close();
  });

  it("is refused outside a page", async () => {
    const { host, client } = await connected();
    await expect(client.exec.list()).rejects.toMatchObject({ code: "CAPABILITY_DENIED" });
    client.close();
    host.close();
  });

  it("watches the list from the start and after each change, until stopped", async () => {
    const { host, client } = await connected({ ...PAGE, processes: [tunnel("p1")] });
    const listener = vi.fn();
    const stop = client.exec.watch(listener);
    await vi.waitFor(() => expect(listener).toHaveBeenLastCalledWith([tunnel("p1")]));
    host.setProcesses([tunnel("p2"), tunnel("p1")]);
    await vi.waitFor(() => expect(listener).toHaveBeenLastCalledWith([tunnel("p2"), tunnel("p1")]));
    stop();
    listener.mockClear();
    host.setProcesses([]);
    await flush();
    expect(listener).not.toHaveBeenCalled();
    expect(host.subscriptions.size).toBe(0);
    client.close();
    host.close();
  });

  it("reads again when a change arrives during a read, one read at a time", async () => {
    const { host, client } = await connected(PAGE);
    const answers: ((processes: ExecProcess[]) => void)[] = [];
    host.handle("exec.list", () => new Promise((resolve) => answers.push(resolve)));
    const listener = vi.fn();
    const stop = client.exec.watch(listener);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    host.setProcesses([]);
    host.setProcesses([]);
    await flush();
    expect(answers).toHaveLength(1);
    answers[0]?.([]);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]?.([tunnel("p1")]);
    await vi.waitFor(() => expect(listener).toHaveBeenLastCalledWith([tunnel("p1")]));
    await flush();
    expect(answers).toHaveLength(2);
    stop();
    client.close();
    host.close();
  });

  it("reports a list it cannot read and recovers with the next change", async () => {
    const { host, client } = await connected(PAGE);
    let broken = true;
    host.handle("exec.list", () => {
      if (broken) throw new Error("offline");
      return [tunnel("p1")];
    });
    const listener = vi.fn();
    const onError = vi.fn();
    const stop = client.exec.watch(listener, { onError });
    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(listener).not.toHaveBeenCalled();
    broken = false;
    host.setProcesses([]);
    await vi.waitFor(() => expect(listener).toHaveBeenLastCalledWith([tunnel("p1")]));
    stop();
    client.close();
    host.close();
  });
});

describe("useProcesses", () => {
  function Running() {
    const { value, error } = useProcesses();
    return <p>{error?.message ?? value?.map((process) => process.id).join(",") ?? "loading"}</p>;
  }

  it("follows the list and keeps up after a failed read", async () => {
    const host = createTestHost({ ...PAGE, processes: [tunnel("p1")] });
    render(
      <CadencrProvider connectOptions={{ transport: host.transport }}>
        <Running />
      </CadencrProvider>,
    );
    expect(await screen.findByText("p1")).toBeTruthy();
    act(() => host.setProcesses([tunnel("p2"), tunnel("p1")]));
    expect(await screen.findByText("p2,p1")).toBeTruthy();
    host.handle("exec.list", () => {
      throw new Error("offline");
    });
    act(() => host.setProcesses([]));
    expect(await screen.findByText("offline")).toBeTruthy();
    cleanup();
    host.close();
  });
});
