/**
 * The members of a `/cadencr:*` skill that puts one task to several models
 * (`/cadencr:council`, `/cadencr:race`): each is a provider, a model and a
 * thinking level, written as a repeated `--member=<provider>,<model>[,<thinking>]`
 * flag that `orchestration_skills/members.rs` reads, next to `--rounds=<n>`.
 */
import { z } from "zod";
import type { RuntimeProviderOption } from "@/api/agentRuntime";
import type { ReadOnlyGuarantee, SkillMembers } from "@/api/generated";
import {
  isThinkingEffortSupported,
  parseThinkingEffort,
  type ThinkingEffortLevel,
} from "@/shared/thinking-effort";
import {
  FLAG_TOKEN,
  isValidFlagToken,
  resolveVirtualSkillCatalogTarget,
  THINKING_FLAG_TOKEN,
  type VirtualSkillTarget,
} from "./virtual-skill-catalog";

export interface VirtualSkillMember extends VirtualSkillTarget {
  thinking?: ThinkingEffortLevel;
}

export const VIRTUAL_SKILL_MEMBERS_SCHEMA = z.array(
  z
    .object({
      providerId: FLAG_TOKEN,
      modelId: FLAG_TOKEN,
      thinking: THINKING_FLAG_TOKEN.optional(),
    })
    .strict(),
);

/** Members suggested before the user picks any: enough to differ, few enough to afford. */
const SUGGESTED_MEMBERS = 3;

/** The letter a member goes by in the wizard, the prompt and the report: A… Z, AA, AB… */
export function memberLetter(index: number): string {
  const last = String.fromCharCode("A".charCodeAt(0) + (index % 26));
  return index < 26 ? last : memberLetter(Math.floor(index / 26) - 1) + last;
}

/** The members whose values can be written as flags, in canonical form. */
export function sanitizeMembers(
  members: readonly VirtualSkillMember[] | undefined,
): VirtualSkillMember[] {
  return (members ?? [])
    .filter((member) => isValidFlagToken(member.providerId) && isValidFlagToken(member.modelId))
    .map(({ providerId, modelId, thinking }) =>
      thinking && isValidFlagToken(thinking)
        ? { providerId, modelId, thinking }
        : { providerId, modelId },
    );
}

/** What keeps a provider's read-only session from writing; the brief alone when unknown. */
export function readOnlyGuarantee(provider: RuntimeProviderOption | undefined): ReadOnlyGuarantee {
  return provider?.read_only ?? "instructions";
}

/**
 * The effort a member starts at: always named, so what the wizard shows is what
 * runs. The middle one, since every level is paid once per round, else the
 * model's own default.
 */
function defaultMemberThinking(
  levels: readonly ThinkingEffortLevel[],
  modelDefault: string | null | undefined,
): ThinkingEffortLevel | undefined {
  return (
    levels.find((level) => level === "medium") ??
    levels.find((level) => level === modelDefault) ??
    levels[0]
  );
}

/** `target` as a member at its model's default effort. */
export function memberFor(
  providers: readonly RuntimeProviderOption[],
  { providerId, modelId }: VirtualSkillTarget,
): VirtualSkillMember {
  const { model, thinkingLevels } = resolveVirtualSkillCatalogTarget(providers, {
    providerId,
    modelId,
  });
  const thinking = defaultMemberThinking(thinkingLevels, model?.default_effort_level);
  return { providerId, modelId, ...(thinking && { thinking }) };
}

/** The provider's models a flag can name, its default first. */
function memberModels(provider: RuntimeProviderOption): VirtualSkillTarget[] {
  const ids = provider.models.map((model) => model.id);
  const { model: preferred } = resolveVirtualSkillCatalogTarget([provider], {
    providerId: provider.id,
    modelId: provider.default_model ?? "",
  });
  const ordered = preferred ? [preferred.id, ...ids.filter((id) => id !== preferred.id)] : ids;
  return sanitizeMembers(ordered.map((modelId) => ({ providerId: provider.id, modelId })));
}

/**
 * The next member worth adding: the provider with the fewest members so far,
 * on its default model, then on one no member uses yet. A provider that holds
 * members to reading only comes before one that is merely asked to.
 */
export function suggestMember(
  providers: readonly RuntimeProviderOption[],
  current: readonly VirtualSkillMember[],
): VirtualSkillMember | undefined {
  const candidates = providers
    .map((provider) => ({
      options: memberModels(provider),
      used: current.filter((member) => member.providerId === provider.id),
      trusted: readOnlyGuarantee(provider) !== "instructions",
    }))
    .filter(({ options }) => options.length > 0)
    .sort((a, b) => a.used.length - b.used.length || Number(b.trusted) - Number(a.trusted));
  const best = candidates[0];
  const target =
    best?.options.find(({ modelId }) => !best.used.some((member) => member.modelId === modelId)) ??
    best?.options[0];
  return target && memberFor(providers, target);
}

function fillMembers(
  members: readonly VirtualSkillMember[],
  count: number,
  providers: readonly RuntimeProviderOption[],
): VirtualSkillMember[] {
  const next = [...members];
  while (next.length < count) {
    const member = suggestMember(providers, next);
    if (!member) break;
    next.push(member);
  }
  return next;
}

/**
 * The saved members still offered by the live catalog, topped up to the
 * skill's minimum. Without any, one per available provider, three at most.
 */
export function reconcileMembers(
  saved: readonly VirtualSkillMember[] | undefined,
  needs: SkillMembers,
  providers: readonly RuntimeProviderOption[],
): VirtualSkillMember[] {
  const kept = sanitizeMembers(saved).flatMap((member): VirtualSkillMember[] => {
    const { provider, model, thinkingLevels } = resolveVirtualSkillCatalogTarget(providers, member);
    if (!provider || !model) return [];
    return isThinkingEffortSupported(thinkingLevels, member.thinking)
      ? [member]
      : [memberFor(providers, member)];
  });
  const wanted = kept.length > 0 ? 0 : Math.min(SUGGESTED_MEMBERS, providers.length);
  return fillMembers(kept, Math.max(wanted, needs.min), providers);
}

export function memberFlags(members: readonly VirtualSkillMember[]): string[] {
  return members.map(
    ({ providerId, modelId, thinking }) =>
      `--member=${[providerId, modelId, ...(thinking ? [thinking] : [])].join(",")}`,
  );
}

/** The member a `--member` value names, or null when it does not read as one. */
export function parseMemberFlag(value: string): VirtualSkillMember | null {
  const [providerId, modelId, level, ...rest] = value.split(",");
  if (!modelId || rest.length > 0) return null;
  if (![providerId, modelId, level ?? "default"].every(isValidFlagToken)) return null;
  const thinking = parseThinkingEffort(level);
  return { providerId, modelId, ...(thinking && { thinking }) };
}

/** A number of rounds a flag or a saved preference can hold. */
export function parseRounds(value: string): number | undefined {
  const rounds = /^\d+$/.test(value) ? Number(value) : 0;
  return rounds > 0 && Number.isSafeInteger(rounds) ? rounds : undefined;
}
