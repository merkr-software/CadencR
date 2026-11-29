import { z } from "zod";
import {
  getPreferences,
  putPreferences,
  resetIdentity,
  type ServiceLogOffReason,
  type TelemetryConsent,
  type TelemetryPreferences as ApiTelemetryState,
} from "./generated";

const status = z.enum(["disabled", "not_configured", "ready", "delivery_failed"]);
/**
 * The service's local log, as Settings shows it. Cosmetic: an unexpected or
 * missing value (an older or newer service) reads as "off for an unknown
 * reason" instead of failing the consent and onboarding gates that parse
 * the same response.
 */
export type ServiceLogView =
  | { state: "active"; path: string }
  | { state: "off"; reason: ServiceLogOffReason | "unknown" };
// Spelled out rather than read from the generated object, which tests that
// mock `./generated` with hooks only don't provide. The mapped type makes
// `tsc` fail when the service adds or drops a reason.
const OFF_REASONS: { readonly [K in ServiceLogOffReason]: K } = {
  starting: "starting",
  in_use: "in_use",
  open_failed: "open_failed",
  write_failed: "write_failed",
  stopped: "stopped",
};
const offReason = z.union([z.enum(OFF_REASONS), z.literal("unknown")]).catch("unknown");
const serviceLogSchema: z.ZodType<ServiceLogView> = z
  .discriminatedUnion("state", [
    z.object({ state: z.literal("active"), path: z.string() }),
    z.object({ state: z.literal("off"), reason: offReason }),
  ])
  .catch({ state: "off", reason: "unknown" });
export type TelemetryState = Omit<ApiTelemetryState, "service_log"> & {
  service_log: ServiceLogView;
};
const telemetryStateSchema: z.ZodType<TelemetryState> = z.object({
  diagnostics_enabled: z.boolean(),
  usage_enabled: z.boolean(),
  audience_enabled: z.boolean(),
  decision_version: z.number().int().nullable(),
  installation_id: z.string().nullable(),
  diagnostics_configured: z.boolean(),
  usage_configured: z.boolean(),
  audience_configured: z.boolean(),
  diagnostics_status: status,
  usage_status: status,
  audience_status: status,
  service_log: serviceLogSchema,
});
export type TelemetryPreferences = Pick<
  TelemetryState,
  "diagnostics_enabled" | "usage_enabled" | "audience_enabled"
>;

export async function readTelemetry(): Promise<TelemetryState> {
  return telemetryStateSchema.parse(await getPreferences());
}
export async function updateTelemetry(data: TelemetryConsent): Promise<TelemetryState> {
  return telemetryStateSchema.parse(await putPreferences(data));
}
export async function resetTelemetryIdentity(): Promise<TelemetryState> {
  return telemetryStateSchema.parse(await resetIdentity());
}

export const TELEMETRY_QUERY_KEY = ["telemetry-preferences"] as const;
export const TELEMETRY_DECISION_VERSION = 1;

export function needsTelemetryDecision(state: TelemetryState): boolean {
  return (state.decision_version ?? 0) < TELEMETRY_DECISION_VERSION;
}
