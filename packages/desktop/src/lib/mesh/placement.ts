import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";
import {
  ExclusionCode,
  placeTask,
  ReasonCode,
  type PlacementAnswer,
  type PlacementEntry,
  type PlacementSummary,
  type ProjectSetting,
} from "@/api/generated";
import { apiErrorMessage } from "@/lib/api-errors";
import type { UiTranslator } from "@/lib/i18n/ui";
import { parseJsonSetting, type ParsedJsonSetting } from "@/lib/json-setting";
import { isMachineReachable } from "@/lib/mesh/machine-state";
import type { RegistryMachine } from "@/stores/machine-registry-store";

/** Feature setting keeping the machine "Auto" chose and why (`PlacementSummary` JSON). */
export const PLACEMENT_SETTING_KEY = "placement";
/** Project setting naming the machine its tasks prefer (a node id; empty for none). */
export const PREFERRED_MACHINE_KEY = "preferred_machine";

/** A placement answer stays fresh this long; sending always asks again. */
const PLACEMENT_STALE_MS = 10_000;

export interface PlacementInput {
  projectId: number;
  providerId: string;
  modelId?: string | null;
  /** Machines this client cannot reach itself. */
  excluded: readonly string[];
}

export function placementQueryKey(input: PlacementInput) {
  return [
    "mesh-placement",
    input.projectId,
    input.providerId,
    input.modelId ?? null,
    [...input.excluded].sort(),
  ] as const;
}

export function placementQueryOptions(input: PlacementInput) {
  return {
    queryKey: placementQueryKey(input),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      placeTask(
        {
          project_id: input.projectId,
          provider_id: input.providerId,
          model_id: input.modelId ?? null,
          exclude_unreachable: [...input.excluded],
        },
        signal,
      ),
    staleTime: PLACEMENT_STALE_MS,
  };
}

/** Ask again now (the provider or the machines may have changed since the menu showed). */
export function resolvePlacement(
  queryClient: QueryClient,
  input: PlacementInput,
): Promise<PlacementAnswer> {
  return queryClient.fetchQuery({ ...placementQueryOptions(input), staleTime: 0 });
}

/**
 * Paired machines the mesh still hears from but this client cannot call
 * (certificate, token, no usable address): the service excludes them with
 * `unreachable_from_device`. Offline ones are excluded as offline already.
 */
export function unreachableMachineIds(
  peerIds: readonly string[],
  machines: Readonly<Record<string, RegistryMachine>>,
): string[] {
  return peerIds.filter((id) => {
    const machine = machines[id];
    if (!machine || machine.connection === "offline") return false;
    return !isMachineReachable(machine.connection) || machine.baseUrl === null;
  });
}

export function chosenEntry(answer: PlacementAnswer): PlacementEntry | undefined {
  const chosen = answer.chosen;
  if (!chosen) return undefined;
  return answer.ranked.find((entry) => entry.node_id === chosen.node_id);
}

/** What stays attached to the conversation once Auto chose. */
export function placementSummary(
  answer: PlacementAnswer,
  now: Date = new Date(),
): PlacementSummary | null {
  const entry = chosenEntry(answer);
  if (!entry) return null;
  return {
    node_id: entry.node_id,
    name: entry.name,
    reasons: entry.reasons,
    decided_at: now.toISOString(),
  };
}

const REASON_CODES = new Set<string>(Object.values(ReasonCode));

function isReasonCode(code: string): code is ReasonCode {
  return REASON_CODES.has(code);
}

/** A `placement` setting as another CadencR version may have written it: unknown reasons are dropped. */
const placementSummarySchema = z.object({
  node_id: z.string().min(1),
  name: z.string(),
  reasons: z.array(z.string()).transform((codes) => codes.filter(isReasonCode)),
  decided_at: z.string(),
});

/** The stored summary (null when unset), or why it cannot be read. */
export function parsePlacementSummary(
  value: string | null | undefined,
): ParsedJsonSetting<PlacementSummary> {
  return parseJsonSetting(value, placementSummarySchema, "a placement summary");
}

/**
 * Keep why Auto chose a machine on the conversation, through `write` (this
 * machine's or another's feature settings). A failure only warns: the
 * conversation itself started.
 */
export async function keepPlacementSummary(
  write: (key: string, value: string) => Promise<unknown>,
  summary: PlacementSummary,
  failure: string,
): Promise<void> {
  try {
    await write(PLACEMENT_SETTING_KEY, JSON.stringify(summary));
  } catch (error) {
    toast.warning(apiErrorMessage(error, failure));
  }
}

/** The project's settings name a preferred machine. */
export function hasPreferredMachine(settings: readonly ProjectSetting[]): boolean {
  return settings.some((setting) => setting.key === PREFERRED_MACHINE_KEY && setting.value);
}

/** One reason, as a few words. */
export function reasonLabel(code: ReasonCode, t: UiTranslator): string {
  switch (code) {
    case ReasonCode.pinned:
      return t("mesh.placement.reason.pinned", "pinned");
    case ReasonCode.pin_unavailable:
      return t("mesh.placement.reason.pinUnavailable", "pinned machine unavailable");
    case ReasonCode.has_project:
      return t("mesh.placement.reason.hasProject", "has the project");
    case ReasonCode.will_clone:
      return t("mesh.placement.reason.willClone", "will clone the project");
    case ReasonCode.requesting_machine:
      return t("mesh.placement.reason.requestingMachine", "this machine");
    case ReasonCode.provider_auth_unknown:
      return t("mesh.placement.reason.providerAuthUnknown", "agent sign-in not checked");
    case ReasonCode.less_loaded:
      return t("mesh.placement.reason.lessLoaded", "less busy");
    case ReasonCode.on_ac_power:
      return t("mesh.placement.reason.onAcPower", "on AC power");
    case ReasonCode.name_order:
      return t("mesh.placement.reason.nameOrder", "first by name");
  }
}

/** One exclusion, as a few words. */
export function exclusionLabel(code: ExclusionCode, t: UiTranslator): string {
  switch (code) {
    case ExclusionCode.offline:
      return t("mesh.placement.exclusion.offline", "offline");
    case ExclusionCode.unreachable_from_device:
      return t("mesh.placement.exclusion.unreachableFromDevice", "can't be reached from here");
    case ExclusionCode.capabilities_unknown:
      return t("mesh.placement.exclusion.capabilitiesUnknown", "agents not checked yet");
    case ExclusionCode.cannot_execute:
      return t("mesh.placement.exclusion.cannotExecute", "can't run agents");
    case ExclusionCode.provider_not_installed:
      return t("mesh.placement.exclusion.providerNotInstalled", "agent not installed");
    case ExclusionCode.provider_signed_out:
      return t("mesh.placement.exclusion.providerSignedOut", "agent signed out");
    case ExclusionCode.git_missing:
      return t("mesh.placement.exclusion.gitMissing", "Git missing");
    case ExclusionCode.version_incompatible:
      return t("mesh.placement.exclusion.versionIncompatible", "incompatible CadencR version");
    case ExclusionCode.at_capacity:
      return t("mesh.placement.exclusion.atCapacity", "at capacity");
    case ExclusionCode.project_unavailable:
      return t("mesh.placement.exclusion.projectUnavailable", "project unavailable");
  }
}

/** Why a machine ranks where it does, or why it is out: one short line. */
export function entryLine(entry: PlacementEntry, t: UiTranslator): string {
  return entry.eligible ? entryLineOf(entry.reasons, t) : exclusionsLineOf(entry.exclusions, t);
}

/** Exclusions as one short line. */
export function exclusionsLineOf(codes: readonly ExclusionCode[], t: UiTranslator): string {
  return codes.map((code) => exclusionLabel(code, t)).join(", ");
}

/** Reasons as one short line. */
export function entryLineOf(reasons: readonly ReasonCode[], t: UiTranslator): string {
  return reasons.map((code) => reasonLabel(code, t)).join(", ");
}

/** Every excluded machine with why, for the "no machine can take it" message. */
export function exclusionsLine(answer: PlacementAnswer, t: UiTranslator): string {
  return answer.ranked
    .filter((entry) => !entry.eligible)
    .map((entry) => `${entry.name} (${entryLine(entry, t)})`)
    .join(" · ");
}
