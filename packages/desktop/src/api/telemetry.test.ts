import { beforeEach, describe, expect, it, vi } from "vitest";
import { readTelemetry } from "./telemetry";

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
