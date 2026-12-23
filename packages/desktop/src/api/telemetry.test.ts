import { beforeEach, describe, expect, it, vi } from "vitest";
import { needsTelemetryDecision, readTelemetry, usageScopeWidened } from "./telemetry";

const mockCustomInstance = vi.fn();
vi.mock("./client", () => ({
  customInstance: (...args: unknown[]) => mockCustomInstance(...args),
}));

const preferences = {
  diagnostics_enabled: false,
  usage_enabled: false,
  audience_enabled: true,
  decision_version: 1,
  installation_id: null,
  diagnostics_configured: false,
  usage_configured: false,
  audience_configured: false,
  diagnostics_status: "disabled",
  usage_status: "disabled",
  audience_status: "not_configured",
};

beforeEach(() => mockCustomInstance.mockReset());

describe("telemetry state", () => {
  it("keeps the service log it is given", async () => {
    mockCustomInstance.mockResolvedValue({
      ...preferences,
      service_log: { state: "active", path: "/u/.cadencr/cache/logs/service.log" },
    });
    await expect(readTelemetry()).resolves.toMatchObject({
      service_log: { state: "active", path: "/u/.cadencr/cache/logs/service.log" },
    });
  });

  it("never fails the consent gates over the service log", async () => {
    for (const service_log of [
      undefined,
      { state: "off", reason: "a_reason_from_a_newer_service" },
      { state: "rotating" },
    ]) {
      mockCustomInstance.mockResolvedValue({ ...preferences, service_log });
      const state = await readTelemetry();
      expect(state.decision_version).toBe(1);
      expect(state.service_log).toEqual({ state: "off", reason: "unknown" });
    }
  });
});

describe("the decision to ask for", () => {
  it.each([
    [null, false, { asks: true, widened: false }],
    [1, true, { asks: true, widened: true }],
    [1, false, { asks: false, widened: false }],
    [2, true, { asks: false, widened: false }],
  ])("version %s with usage %s", async (decision_version, usage_enabled, expected) => {
    mockCustomInstance.mockResolvedValue({ ...preferences, decision_version, usage_enabled });
    const state = await readTelemetry();
    expect({ asks: needsTelemetryDecision(state), widened: usageScopeWidened(state) }).toEqual(
      expected,
    );
  });
});
