import { describe, expect, it } from "vitest";
import { createDiagnosticHistory } from "./renderer-diagnostic-history";
import { diagnosticEventSchema, type DiagnosticEvent } from "@/shared/renderer-diagnostics";

const message = { domain: "session", action: "message" };
const usage = { domain: "session", action: "usage_update" };

function clock(start = 1_000) {
  const time = { now: start };
  return { time, history: createDiagnosticHistory(() => time.now) };
}

/** Agents streaming at the reported rate: ~20 session.message and 5 usage_update per second. */
function streamFor(
  time: { now: number },
  history: ReturnType<typeof createDiagnosticHistory>,
  ms: number,
) {
  for (let elapsed = 0; elapsed < ms; elapsed += 50) {
    time.now += 50;
    history.record("stream", message);
    if (elapsed % 200 === 0) history.record("stream", usage);
  }
}

const isBurst = (event: DiagnosticEvent) =>
  event.detail.action === "message" || event.detail.action === "usage_update";

describe("diagnostic history", () => {
  it("bounds history, aggregates interleaved stream bursts and freezes crash snapshots", () => {
    const { time, history } = clock();
    history.record("navigation", { route: "/agents" });
    for (let i = 0; i < 1000; i++) {
      history.record("stream", { action: "text.delta" });
      history.record("stream", { action: "tool.delta" });
    }
    const crash = history.snapshot();
    expect(crash.map((item) => item.count)).toEqual([1, 1000, 1000]);
    history.record("stream", { action: "text.delta" });
    expect(crash[1].count).toBe(1000);
    for (let i = 0; i < 150; i++) {
      time.now += 1000;
      history.record("viewport", { width: i });
    }
    const bounded = history.snapshot();
    expect(bounded).toHaveLength(100);
    expect(bounded.at(-1)?.detail).toEqual({ width: 149 });
    time.now += 10 * 60_000 + 1;
    expect(history.snapshot()).toEqual([]);
  });

  it("keeps navigation, interaction and errors through a long burst of session.message and usage_update", () => {
    const { time, history } = clock();
    history.record("navigation", { route: "/settings" });
    history.record("interaction", { element: "button", tab: false });
    history.record("stream", { domain: "session", action: "error", code: "SDK_ERROR" });
    streamFor(time, history, 5 * 60_000);
    history.record("navigation", { route: "/agents" });

    const snapshot = history.snapshot();
    expect(snapshot.length).toBeLessThanOrEqual(100);
    for (const event of snapshot) expect(diagnosticEventSchema.parse(event)).toEqual(event);
    expect(snapshot.slice(0, 3).map((event) => event.kind)).toEqual([
      "navigation",
      "interaction",
      "stream",
    ]);
    expect(snapshot[2].detail.code).toBe("SDK_ERROR");
    expect(snapshot.at(-1)?.detail).toEqual({ route: "/agents" });

    // Bursts are merged and confined to their own small buffer and minute.
    const bursts = snapshot.filter(isBurst);
    expect(bursts.length).toBeLessThanOrEqual(20);
    expect(bursts.reduce((total, event) => total + event.count, 0)).toBeGreaterThan(1000);
    for (const burst of bursts) {
      expect(burst.lastAt! - burst.at).toBeLessThan(10_000);
      expect(time.now - burst.lastAt!).toBeLessThanOrEqual(60_000);
    }
    expect(bursts.some((burst) => burst.detail.action === "usage_update")).toBe(true);
  });

  it("splits bursts at a pause and drops them after a minute while context stays for ten minutes", () => {
    const { time, history } = clock();
    history.record("navigation", { route: "/settings" });
    streamFor(time, history, 1_000);
    time.now += 2_500;
    streamFor(time, history, 1_000);
    const bursts = history.snapshot().filter((event) => event.detail.action === "message");
    expect(bursts.map((event) => event.count)).toEqual([20, 20]);
    expect(bursts[1].at - bursts[0].lastAt!).toBeGreaterThanOrEqual(2_000);

    time.now += 60_001;
    expect(history.snapshot().map((event) => event.kind)).toEqual(["navigation"]);
    time.now += 9 * 60_000;
    expect(history.snapshot()).toEqual([]);
  });

  it("gives context the entry budget that bursts leave unused", () => {
    const { time, history } = clock();
    for (let i = 0; i < 150; i++) {
      time.now += 100;
      history.record("interaction", { element: "button", tab: i % 2 === 0 });
    }
    expect(history.snapshot()).toHaveLength(100);
    streamFor(time, history, 30_000);
    const snapshot = history.snapshot();
    const bursts = snapshot.filter(isBurst);
    expect(snapshot).toHaveLength(100);
    expect(bursts.length).toBeGreaterThan(0);
    expect(snapshot.filter((event) => event.kind === "interaction")).toHaveLength(
      100 - bursts.length,
    );
  });
});
