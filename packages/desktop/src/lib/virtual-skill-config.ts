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
import type { SkillWorktree, VirtualSkillPayload } from "@/api/generated";
import type { ThinkingEffortLevel } from "@/shared/thinking-effort";
import type { PermissionMode } from "@/types/permission-mode";

export interface VirtualSkillConfig {
  /** Provider and model are pinned together, from the one picker selection. */
  target?: { providerId: string; modelId: string };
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
}

/** `VirtualSkillConfig.machine` value letting the placement service choose. */
export const AUTO_MACHINE = "auto";

/** A concrete other machine, neither this one nor Auto. */
function elsewhere(config: VirtualSkillConfig): boolean {
  return config.machine !== undefined && config.machine !== AUTO_MACHINE;
}

export const EMPTY_VIRTUAL_SKILL_CONFIG: VirtualSkillConfig = {};

/** A prompt-leading `/cadencr:<name>` or `$cadencr:<name>`: trigger, then command. */
const SKILL_COMMAND = /^(\s*[/$])(cadencr:[a-z-]+)(?=\s|$)/;

/** The `cadencr:<name>` command a prompt starts with, or null. */
export function virtualSkillCommandOf(text: string): string | null {
  return SKILL_COMMAND.exec(text)?.[2] ?? null;
}

/** A skill gets a wizard only when it has something to configure. */
export function hasVirtualSkillParameters(skill: VirtualSkillPayload): boolean {
  return (
    skill.parameters.agent ||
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
  const flags: string[] = [];
  if (skill.parameters.agent && config.target) {
    flags.push(`--provider=${config.target.providerId}`, `--model=${config.target.modelId}`);
    if (config.thinking) flags.push(`--thinking=${config.thinking}`);
    if (config.permissionMode) flags.push(`--mode=${config.permissionMode}`);
  }
  // Auto is resolved to a machine before the flags are written, except for a
  // scheduled prompt: the service resolves it at each run.
  const autoKept = options.scheduled === true && config.machine === AUTO_MACHINE;
  if ((elsewhere(config) || autoKept) && offersVirtualSkillMachine(skill)) {
    flags.push(`--machine=${config.machine}`);
  }
  const worktrees = virtualSkillWorktrees(skill, config);
  if (config.worktree && config.worktree !== worktrees[0] && worktrees.includes(config.worktree)) {
    flags.push(`--worktree=${config.worktree}`);
  }
  return flags;
}

/**
 * The prompt with the pinned configuration written as flags after the skill
 * command. Unchanged when the prompt doesn't invoke `skill` or nothing is
 * pinned. Flags the user typed by hand follow these, and the backend keeps the
 * last occurrence, so a hand-typed flag wins.
 */
export function applyVirtualSkillConfig(
  text: string,
  skill: VirtualSkillPayload,
  config: VirtualSkillConfig,
  options: VirtualSkillFlagOptions = {},
): string {
  const match = SKILL_COMMAND.exec(text);
  if (!match || match[2] !== skill.command) return text;
  const flags = virtualSkillFlags(skill, config, options);
  if (flags.length === 0) return text;
  const head = match[0];
  const rest = text.slice(head.length).trimStart();
  return [head, ...flags, ...(rest ? [rest] : [])].join(" ");
}
