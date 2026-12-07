import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createHealthWake,
  createStartupWatchdog,
  recordStartupProgress,
  startupAbsoluteTimeoutMs,
  startupHealthIntervalMs,
  startupStallTimeoutMs,
  startupWatchdogFailure,
  waitForHealthy,
} from "./sidecar-health";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("health wake", () => {
  it("ends a wait as soon as the service reports it is listening", async () => {
    vi.useFakeTimers();
    const wake = createHealthWake();
    let done = false;
    const waiting = wake.wait(500).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(10);
    expect(done).toBe(false);
    wake.wake();
    await waiting;
    expect(done).toBe(true);
  });

  it("keeps a wake that arrives during a probe for the next wait", async () => {
    vi.useFakeTimers();
    const wake = createHealthWake();
    wake.wake();
    await wake.wait(500);
    // Consumed: the following wait is a full interval again.
    let done = false;
    const waiting = wake.wait(500).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(499);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await waiting;
    expect(done).toBe(true);
  });

  it("probes again right away instead of at the next poll", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("ECONNREFUSED"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ service: "cadencr" })));
    vi.stubGlobal("fetch", fetchMock);
    const wake = createHealthWake();
    let healthy = false;
    const waiting = waitForHealthy(
      "http://127.0.0.1:5004",
      "token",
      () => false,
      createStartupWatchdog(),
      wake,
    ).then(() => (healthy = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    wake.wake();
    await vi.advanceTimersByTimeAsync(0);
    await waiting;
    expect(healthy).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("sidecar startup watchdog", () => {
  it("refreshes its deadline whenever the service reports progress", () => {
    const watchdog = createStartupWatchdog(100);
    recordStartupProgress(watchdog, "backing_up", 500);
    expect(watchdog).toEqual({ phase: "backing_up", phaseStartedAt: 500, lastProgressAt: 500 });

    recordStartupProgress(watchdog, "backing_up", 1_000);
    expect(watchdog).toEqual({ phase: "backing_up", phaseStartedAt: 500, lastProgressAt: 1_000 });
  });

  it("gives database phases a much longer stall budget", () => {
    expect(startupStallTimeoutMs("backing_up")).toBeGreaterThan(
      startupStallTimeoutMs("starting_service"),
    );
    expect(startupStallTimeoutMs("compacting_database")).toBe(startupStallTimeoutMs("migrating"));
    expect(startupStallTimeoutMs("optimizing_storage")).toBe(startupStallTimeoutMs("migrating"));
    expect(startupAbsoluteTimeoutMs("backing_up")).toBeGreaterThan(
      startupStallTimeoutMs("backing_up"),
    );
    const watchdog = createStartupWatchdog(0);
    recordStartupProgress(watchdog, "migrating", 1_000);
    expect(startupWatchdogFailure(watchdog, 31_000)).toBeNull();
  });

  it("probes slowly while startup is known to be inside SQLite work", () => {
    expect(startupHealthIntervalMs("backing_up")).toBeGreaterThan(
      startupHealthIntervalMs("starting_service"),
    );
    expect(startupHealthIntervalMs("compacting_database")).toBe(
      startupHealthIntervalMs("migrating"),
    );
    expect(startupHealthIntervalMs("optimizing_storage")).toBe(
      startupHealthIntervalMs("migrating"),
    );
    expect(startupHealthIntervalMs("waiting_for_service")).toBe(
      startupHealthIntervalMs("starting_service"),
    );
  });

  it("bounds external dev-service waiting without using unreachable heartbeat deadlines", () => {
    expect(startupStallTimeoutMs("waiting_for_service")).toBeGreaterThan(
      startupStallTimeoutMs("starting_service"),
    );
    expect(startupStallTimeoutMs("waiting_for_service")).toBeLessThan(
      startupStallTimeoutMs("migrating"),
    );
    expect(startupAbsoluteTimeoutMs("waiting_for_service")).toBe(
      startupStallTimeoutMs("waiting_for_service"),
    );
  });

  it("enforces an absolute phase deadline even while heartbeats continue", () => {
    const watchdog = createStartupWatchdog(0);
    recordStartupProgress(watchdog, "backing_up", 100);
    const deadline = startupAbsoluteTimeoutMs("backing_up");

    recordStartupProgress(watchdog, "backing_up", 100 + deadline - 1);
    expect(startupWatchdogFailure(watchdog, 100 + deadline)).toBe(
      "Startup deadline exceeded during backing_up",
    );
  });
});
