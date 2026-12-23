/**
 * Reading a `/cadencr:*` command and the flags typed after it, as
 * `orchestration_skills::config::SkillConfig::parse` does: the leading flags the
 * skill accepts, up to the first one it does not.
 */
import { SkillWorktree, type VirtualSkillPayload } from "@/api/generated";
import { isValidFlagToken } from "./virtual-skill-catalog";
import { parseMemberFlag, parseRounds, type VirtualSkillMember } from "./virtual-skill-members";

/** Matches all three invocation forms accepted by orchestration_skills::invocation. */
const SKILL_COMMAND = /^(\s*[/$]?)(cadencr:[a-z-]+)(?=\s|$)/;

const AGENT_FLAGS: readonly string[] = ["provider", "model", "thinking", "mode"];

/** The `cadencr:<name>` command a prompt starts with, or null. */
export function virtualSkillCommandOf(text: string): string | null {
  return SKILL_COMMAND.exec(text)?.[2] ?? null;
}

/** `text` cut after its command, when that is `skill`'s. */
export function splitSkillPrompt(
  text: string,
  skill: VirtualSkillPayload,
): { head: string; rest: string } | null {
  const match = SKILL_COMMAND.exec(text);
  if (match?.[2] !== skill.command) return null;
  return { head: match[0], rest: text.slice(match[0].length).trimStart() };
}

/** What the user typed by hand among a command's leading flags. */
export interface TypedSkillFlags {
  /** They would add up with the wizard's instead of replacing them, so they stand for them. */
  members: VirtualSkillMember[];
  /** The last one wins, as for `worktree`. */
  rounds?: number;
  worktree?: SkillWorktree;
}

export function typedSkillFlags(text: string, skill: VirtualSkillPayload): TypedSkillFlags {
  const typed: TypedSkillFlags = { members: [] };
  for (const [token] of (splitSkillPrompt(text, skill)?.rest ?? "").matchAll(/\S+/g)) {
    const flag = /^--(\w+)=(.+)$/.exec(token);
    if (!flag || !readFlag(typed, flag[1], flag[2], skill)) break;
  }
  return typed;
}

/** Takes the flag into `typed`; false when the skill refuses it. */
function readFlag(
  typed: TypedSkillFlags,
  name: string,
  value: string,
  { parameters }: VirtualSkillPayload,
): boolean {
  if (name === "member" && parameters.members) {
    const member = parseMemberFlag(value);
    if (member) typed.members.push(member);
    return member !== null;
  }
  if (!isValidFlagToken(value)) return false;
  if (name === "rounds" && parameters.members) {
    const rounds = parseRounds(value);
    typed.rounds = rounds ?? typed.rounds;
    return rounds !== undefined;
  }
  if (name === "worktree") {
    const offered = [...parameters.worktrees, ...parameters.machine_worktrees];
    const worktree = offered.find((item) => item === value);
    typed.worktree = worktree ?? typed.worktree;
    return worktree !== undefined;
  }
  if (name === "machine") return parameters.machine_worktrees.length > 0;
  return parameters.agent && AGENT_FLAGS.includes(name);
}

/** The pinned configuration once the members typed by hand stand for its own. */
export function besideTypedMembers<T extends { members?: VirtualSkillMember[] }>(
  config: T,
  typed: TypedSkillFlags,
): T {
  return typed.members.length > 0 ? { ...config, members: undefined } : config;
}
