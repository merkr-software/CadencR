import { useCallback, useMemo, useState } from "react";
import type { SkillWorktree, VirtualSkillPayload } from "@/api/generated";
import { offersVirtualSkillMachine, type VirtualSkillConfig } from "@/lib/virtual-skill-config";

/** Where a skill's session goes when not simply on this machine. */
export interface SkillAway {
  /** Another machine's node id, or `AUTO_MACHINE`. */
  machine: string;
  /** Its placement there; `undefined`: the default one. */
  worktree?: SkillWorktree;
}

/**
 * The machine picked for each skill, kept for the composer's lifetime and
 * never saved: a remembered machine could be offline or unpaired next time.
 */
export function useSkillAway(skill: VirtualSkillPayload | undefined): {
  away: SkillAway | null;
  setAway: (away: SkillAway | null) => void;
} {
  const [picked, setPicked] = useState<Readonly<Record<string, SkillAway | null>>>({});
  const command = skill && offersVirtualSkillMachine(skill) ? skill.command : undefined;
  const away = (command && picked[command]) || null;
  const setAway = useCallback(
    (next: SkillAway | null): void => {
      if (command) setPicked((current) => ({ ...current, [command]: next }));
    },
    [command],
  );
  return useMemo(() => ({ away, setAway }), [away, setAway]);
}

/** The saved configuration moved to where this composer places the session. */
export function withSkillAway(
  saved: VirtualSkillConfig,
  away: SkillAway | null,
): VirtualSkillConfig {
  return away ? { ...saved, machine: away.machine, worktree: away.worktree } : saved;
}
