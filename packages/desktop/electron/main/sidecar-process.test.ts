import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SERVICE_STOP_GRACE_MS, stopChild, type ServiceProcess } from "./sidecar-process";

class FakeService extends EventEmitter {
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly signals: NodeJS.Signals[] = [];

  constructor(private readonly exitOn: NodeJS.Signals | null) {
    super();
  }

  kill(signal: NodeJS.Signals): boolean {
    this.signals.push(signal);
    if (signal === this.exitOn) this.exitAfter(0, signal);
    return true;
  }

  exitAfter(ms: number, signal: NodeJS.Signals | null = null): void {
    setTimeout(() => {
      this.exitCode = signal ? null : 0;
      this.signalCode = signal;
      this.emit("exit");
    }, ms);
  }
}

const asProcess = (fake: FakeService): ServiceProcess => fake as unknown as ServiceProcess;

describe("stopChild", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("leaves a service that takes 7 s to stop cleanly alone", async () => {
    const service = new FakeService(null);
    const stopped = stopChild(asProcess(service));
    service.exitAfter(7_000);
    await vi.advanceTimersByTimeAsync(7_000);
    await stopped;
    expect(service.signals).toEqual(["SIGTERM"]);
  });

  it("kills a service that is still running once the grace period ends", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const service = new FakeService("SIGKILL");
    const stopped = stopChild(asProcess(service));
    await vi.advanceTimersByTimeAsync(SERVICE_STOP_GRACE_MS - 1);
    expect(service.signals).toEqual(["SIGTERM"]);
    await vi.advanceTimersByTimeAsync(1);
    await vi.runAllTimersAsync();
    await stopped;
    expect(service.signals).toEqual(["SIGTERM", "SIGKILL"]);
  });
});
