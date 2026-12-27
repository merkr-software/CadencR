/** What a `/cadencr:*` skill's pinned agent resolves to in the live agent catalog. */
import { z } from "zod";
import type { RuntimeModelOption, RuntimeProviderOption } from "@/api/agentRuntime";
import { resolveProviderModelAlias } from "@/lib/provider-model-aliases";
import { getVisibleModes, type ProviderMode } from "@/lib/provider-modes";
import {
  parseThinkingEffort,
  supportedThinkingEffortLevels,
  type ThinkingEffortLevel,
} from "@/shared/thinking-effort";
import type { PermissionMode } from "@/types/permission-mode";

/** Provider and model, pinned together from the one picker selection. */
export interface VirtualSkillTarget {
  providerId: string;
  modelId: string;
}

export interface VirtualSkillAgentCatalogContext {
  /** Available runtime providers from `availableCatalogProviders(...)`. */
  providers: readonly RuntimeProviderOption[];
  /** Enabled opt-in permission modes for a provider (e.g. `bypassPermissions`). */
  enabledOptInModesFor: (providerId: string) => PermissionMode[];
}

/**
 * Mirrors `orchestration_skills::config::is_valid_flag_value` so persisted and
 * emitted flag values always parse cleanly and never break subsequent flags.
 */
const FLAG_TOKEN_PATTERN = /^[A-Za-z0-9._:/@[\]-]+$/;

export function isValidFlagToken(value: string): boolean {
  return FLAG_TOKEN_PATTERN.test(value);
}

export const FLAG_TOKEN = z.string().refine(isValidFlagToken);

export const THINKING_FLAG_TOKEN = FLAG_TOKEN.transform((value) =>
  parseThinkingEffort(value),
).refine((value): value is ThinkingEffortLevel => value !== undefined);

/** Resolve a pinned `(providerId, modelId)` against the live runtime catalog. */
export function resolveVirtualSkillCatalogTarget(
  providers: readonly RuntimeProviderOption[],
  target: VirtualSkillTarget,
): {
  provider: RuntimeProviderOption | undefined;
  model: RuntimeModelOption | undefined;
  thinkingLevels: ThinkingEffortLevel[];
} {
  const provider = providers.find((entry) => entry.id === target.providerId);
  const models = provider?.models ?? [];
  const resolvedModelId = resolveProviderModelAlias(target.providerId, target.modelId, models);
  const model = models.find((entry) => entry.id === resolvedModelId);
  const thinkingLevels = supportedThinkingEffortLevels(model).filter(isValidFlagToken);
  return { provider, model, thinkingLevels };
}

/** Visible permission modes for a skill's spawned session, restricted to valid flag tokens. */
export function visibleVirtualSkillModes(
  provider: RuntimeProviderOption | undefined,
  providerId: string,
  enabledOptInModes: PermissionMode[],
): ProviderMode[] {
  return getVisibleModes(providerId, enabledOptInModes, provider?.modes).filter((mode) =>
    isValidFlagToken(mode.id),
  );
}
