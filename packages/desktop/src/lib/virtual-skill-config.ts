/**
 * The configuration a user pins for a spawning `/cadencr:*` virtual skill in
 * the composer's skill wizard.
 *
 * The choices travel as leading `--key=value` flags right after the command
 * (`/cadencr:review --model=gpt-5 branch`). The backend's expansion
 * (`orchestration_skills/config.rs`) consumes them and tells the agent to pass
 * them to every `project_spawn_session` call, so they stay visible in the
 * transcript and can be typed by hand.
 */
import { z } from "zod";
import { SkillWorktree, type VirtualSkillPayload } from "@/api/generated";
import { translateUi } from "@/lib/i18n/ui";
import { parseJsonSetting, VIRTUAL_SKILL_CONFIG_SETTING_PREFIX } from "@/lib/json-setting";
import {
  FLAG_TOKEN,
  isValidFlagToken,
  resolveVirtualSkillCatalogTarget,
  THINKING_FLAG_TOKEN,
  visibleVirtualSkillModes,
  type VirtualSkillAgentCatalogContext,
  type VirtualSkillTarget,
} from "@/lib/virtual-skill-catalog";
import { besideTypedMembers, splitSkillPrompt, typedSkillFlags } from "@/lib/virtual-skill-flags";
import {
  memberFlags,
  reconcileMembers,
  sanitizeMembers,
  VIRTUAL_SKILL_MEMBERS_SCHEMA,
  type VirtualSkillMember,
} from "@/lib/virtual-skill-members";
import { isThinkingEffortSupported, type ThinkingEffortLevel } from "@/shared/thinking-effort";
import { parsePermissionMode, type PermissionMode } from "@/types/permission-mode";

export interface VirtualSkillConfig {
  /** Provider and model are pinned together, from the one picker selection. */
  target?: VirtualSkillTarget;
  thinking?: ThinkingEffortLevel;
  permissionMode?: PermissionMode;
  /** `undefined` keeps the skill's default placement (its first worktree). */
  worktree?: SkillWorktree;
  /**
   * Node id of another machine of the mesh to run on; `undefined`: this
   * machine; [`AUTO_MACHINE`]: the placement service chooses when the prompt
   * is sent (until then the session is configured as on this machine).
   */
  machine?: string;
  /** For a skill that takes several models: who takes part, in order. */
  members?: VirtualSkillMember[];
  /** How many turns each of them runs; `undefined`: the skill's default. */
  rounds?: number;
}

/** `VirtualSkillConfig.machine` value letting the placement service choose. */
export const AUTO_MACHINE = "auto";

/** A concrete other machine, neither this one nor Auto. */
function elsewhere(config: VirtualSkillConfig): boolean {
  return config.machine !== undefined && config.machine !== AUTO_MACHINE;
}

export type VirtualSkillConfigUpdate = (current: VirtualSkillConfig) => VirtualSkillConfig;

export const EMPTY_VIRTUAL_SKILL_CONFIG: VirtualSkillConfig = {};

/** Workspace setting key holding the saved wizard preferences for `command` (`cadencr:<name>`). */
export function virtualSkillConfigSettingKey(command: string): string {
  const name = command.startsWith("cadencr:") ? command.slice("cadencr:".length) : command;
  return `${VIRTUAL_SKILL_CONFIG_SETTING_PREFIX}${name}`;
}

const SKILL_WORKTREE_SCHEMA = z.enum(SkillWorktree);

const VIRTUAL_SKILL_CONFIG_SCHEMA = z
  .object({
    target: z
      .object({
        providerId: FLAG_TOKEN,
        modelId: FLAG_TOKEN,
      })
      .strict()
      .optional(),
    thinking: THINKING_FLAG_TOKEN.optional(),
    permissionMode: FLAG_TOKEN.transform((value) => parsePermissionMode(value))
      .refine((value): value is PermissionMode => value !== null)
      .optional(),
    worktree: SKILL_WORKTREE_SCHEMA.optional(),
    members: VIRTUAL_SKILL_MEMBERS_SCHEMA.optional(),
    rounds: z.number().int().positive().optional(),
  })
  .strict();

interface ParsedVirtualSkillConfig {
  config: VirtualSkillConfig;
  error: string | null;
}

/** Parse one skill's stored JSON preference. Unset reads as empty without error. */
export function parseVirtualSkillConfig(raw: string | null | undefined): ParsedVirtualSkillConfig {
  const { value, error } = parseJsonSetting(
    raw,
    VIRTUAL_SKILL_CONFIG_SCHEMA,
    translateUi(
      "conversation.composer.virtualSkillWizard.invalidPreferences",
      "expected a saved skill configuration object",
    ),
  );
  if (error !== null || value === null) return { config: EMPTY_VIRTUAL_SKILL_CONFIG, error };
  return { config: value, error: null };
}

export function isEmptyVirtualSkillConfig(config: VirtualSkillConfig): boolean {
  return (
    !config.target &&
    !config.thinking &&
    !config.permissionMode &&
    !config.worktree &&
    !config.machine &&
    !config.members?.length &&
    !config.rounds
  );
}

/** The worktree shown for `skill`: the saved choice if still offered, else the skill's default. */
export function resolveSkillWorktree(
  options: readonly SkillWorktree[],
  worktree: SkillWorktree | undefined,
): SkillWorktree {
  return worktree && options.includes(worktree) ? worktree : options[0];
}

/** The valid choices, without the machine: it is never stored (it may be gone next time). */
function sanitizeVirtualSkillConfig(
  config: VirtualSkillConfig,
  includeAgent = true,
): VirtualSkillConfig {
  const next: VirtualSkillConfig = {};
  if (
    includeAgent &&
    config.target &&
    isValidFlagToken(config.target.providerId) &&
    isValidFlagToken(config.target.modelId)
  ) {
    next.target = {
      providerId: config.target.providerId,
      modelId: config.target.modelId,
    };
    if (config.thinking && isValidFlagToken(config.thinking)) next.thinking = config.thinking;
    if (config.permissionMode && isValidFlagToken(config.permissionMode)) {
      next.permissionMode = config.permissionMode;
    }
  }
  if (config.worktree) next.worktree = config.worktree;
  const members = sanitizeMembers(config.members);
  if (members.length > 0) next.members = members;
  if (config.rounds) next.rounds = config.rounds;
  return next;
}

/**
 * Strip options `skill` does not accept (or that match its default) so the
 * stored preference and the wizard UI always agree with the emitted flags.
 */
export function normalizeVirtualSkillConfig(
  skill: VirtualSkillPayload,
  config: VirtualSkillConfig,
): VirtualSkillConfig {
  const next = sanitizeVirtualSkillConfig(config, skill.parameters.agent);
  if (config.machine && offersVirtualSkillMachine(skill)) next.machine = config.machine;
  const needs = skill.parameters.members;
  if (!needs) delete next.members;
  if (!needs || next.rounds === needs.rounds) delete next.rounds;
  const worktrees = virtualSkillWorktrees(skill, next);
  const resolved =
    worktrees.length > 1 ? resolveSkillWorktree(worktrees, next.worktree) : undefined;
  if (resolved && resolved !== worktrees[0]) next.worktree = resolved;
  else delete next.worktree;
  return isEmptyVirtualSkillConfig(next) ? EMPTY_VIRTUAL_SKILL_CONFIG : next;
}

/**
 * Validate a skill's configuration against the live runtime catalog and active
 * permission opt-ins. Disappeared providers/models drop agent options while
 * preserving a valid worktree; unsupported thinking levels or disabled modes
 * drop only those fields. A skill that takes members always gets enough of them.
 */
export function reconcileVirtualSkillConfig(
  skill: VirtualSkillPayload,
  config: VirtualSkillConfig,
  catalog?: VirtualSkillAgentCatalogContext,
): VirtualSkillConfig {
  const normalized = normalizeVirtualSkillConfig(skill, config);
  if (!catalog) return normalized;
  const needs = skill.parameters.members;
  if (needs) {
    const members = reconcileMembers(normalized.members, needs, catalog.providers);
    return { ...normalized, members };
  }
  const { target, worktree, machine } = normalized;
  if (!target) return normalized;

  const where: VirtualSkillConfig = { ...(machine && { machine }), ...(worktree && { worktree }) };
  const withoutAgent = isEmptyVirtualSkillConfig(where) ? EMPTY_VIRTUAL_SKILL_CONFIG : where;
  const { provider, model, thinkingLevels } = resolveVirtualSkillCatalogTarget(
    catalog.providers,
    target,
  );
  if (!provider || !model) return withoutAgent;

  const thinking = isThinkingEffortSupported(thinkingLevels, normalized.thinking)
    ? normalized.thinking
    : undefined;
  const visibleModes = visibleVirtualSkillModes(
    provider,
    provider.id,
    catalog.enabledOptInModesFor(provider.id),
  );
  const permissionMode =
    visibleModes.length >= 2 &&
    normalized.permissionMode &&
    visibleModes.some((mode) => mode.id === normalized.permissionMode)
      ? normalized.permissionMode
      : undefined;

  const next: VirtualSkillConfig = {
    ...where,
    target: { providerId: provider.id, modelId: target.modelId },
  };
  if (thinking) next.thinking = thinking;
  if (permissionMode) next.permissionMode = permissionMode;
  return next;
}

/** Canonical JSON representation for workspace settings storage; the machine is not stored. */
export function serializeVirtualSkillConfig(config: VirtualSkillConfig): string {
  return JSON.stringify(sanitizeVirtualSkillConfig(config));
}

/** A skill gets a wizard only when it has something to configure. */
export function hasVirtualSkillParameters(skill: VirtualSkillPayload): boolean {
  return (
    skill.parameters.agent ||
    skill.parameters.members != null ||
    skill.parameters.worktrees.length > 1 ||
    offersVirtualSkillMachine(skill)
  );
}

/** The skill can run its session on another machine of the mesh. */
export function offersVirtualSkillMachine(skill: VirtualSkillPayload): boolean {
  return skill.parameters.machine_worktrees.length > 0;
}

/** The placements offered where the session runs, its default first. */
export function virtualSkillWorktrees(
  skill: VirtualSkillPayload,
  config: VirtualSkillConfig,
): readonly SkillWorktree[] {
  return elsewhere(config) && offersVirtualSkillMachine(skill)
    ? skill.parameters.machine_worktrees
    : skill.parameters.worktrees;
}

/**
 * The configuration with its session moved to `machine` (`undefined`: this
 * machine). Another machine cannot share this worktree: "same" becomes the
 * pushed branch there and back again, and a placement the new side does not
 * offer falls back to its default.
 */
export function withVirtualSkillMachine(
  skill: VirtualSkillPayload,
  config: VirtualSkillConfig,
  machine: string | undefined,
): VirtualSkillConfig {
  const next: VirtualSkillConfig = { ...config, machine };
  const offered = virtualSkillWorktrees(skill, next);
  const counterpart = config.worktree && swapWorktree(config.worktree, elsewhere(next));
  return {
    ...next,
    worktree: counterpart && offered.includes(counterpart) ? counterpart : undefined,
  };
}

function swapWorktree(worktree: SkillWorktree, away: boolean): SkillWorktree {
  if (away && worktree === "same") return "pushed";
  if (!away && worktree === "pushed") return "same";
  return worktree;
}

/**
 * How the flags are written: `scheduled` keeps Auto as `--machine=auto`, which
 * the service resolves when the scheduled prompt runs; a send resolves it first.
 */
export interface VirtualSkillFlagOptions {
  scheduled?: boolean;
}

/** The flags `applyVirtualSkillConfig` writes after the command, in order. */
export function virtualSkillFlags(
  skill: VirtualSkillPayload,
  config: VirtualSkillConfig,
  options: VirtualSkillFlagOptions = {},
): string[] {
  const normalized = normalizeVirtualSkillConfig(skill, config);
  const flags = memberFlags(normalized.members ?? []);
  if (normalized.rounds) flags.push(`--rounds=${normalized.rounds}`);
  if (normalized.target) {
    flags.push(
      `--provider=${normalized.target.providerId}`,
      `--model=${normalized.target.modelId}`,
    );
    if (normalized.thinking) flags.push(`--thinking=${normalized.thinking}`);
    if (normalized.permissionMode) flags.push(`--mode=${normalized.permissionMode}`);
  }
  // Auto is resolved to a machine before the flags are written, except for a
  // scheduled prompt: the service resolves it at each run.
  const { machine, worktree } = normalized;
  if (machine && (machine !== AUTO_MACHINE || options.scheduled === true)) {
    flags.push(`--machine=${machine}`);
  }
  if (worktree) {
    flags.push(`--worktree=${worktree}`);
  }
  return flags;
}

/**
 * The prompt with the pinned configuration written as flags after the skill
 * command. Unchanged when the prompt doesn't invoke `skill` or nothing is
 * pinned. Flags the user typed by hand follow these, and the backend keeps the
 * last occurrence, so a hand-typed flag wins; hand-typed members replace these.
 */
export function applyVirtualSkillConfig(
  text: string,
  skill: VirtualSkillPayload,
  config: VirtualSkillConfig,
  options: VirtualSkillFlagOptions = {},
): string {
  const prompt = splitSkillPrompt(text, skill);
  if (!prompt) return text;
  const { head, rest } = prompt;
  const pinned = besideTypedMembers(config, typedSkillFlags(text, skill));
  const flags = virtualSkillFlags(skill, pinned, options);
  if (flags.length === 0) return text;
  return [head, ...flags, ...(rest ? [rest] : [])].join(" ");
}
