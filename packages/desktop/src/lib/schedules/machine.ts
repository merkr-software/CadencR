import type { ScheduleTarget } from "@/api/generated";

/**
 * Whether the schedule's runs go to another machine: a paired machine's id
 * or `auto` in `target.node`. `null` (or blank) is this machine.
 */
export function runsOnAnotherMachine(target: ScheduleTarget): boolean {
  return (target.node?.trim() ?? "") !== "";
}

/** What a schedule on another machine cannot carry. */
export type ScheduleMachineConflict = "kind" | "condition" | "profile";

/**
 * Why the service would refuse this target on another machine, mirroring
 * `machine_target::normalize`: only a new-conversation schedule
 * (`SCHEDULE_NODE_NEEDS_NEW_CONVERSATION`), without a gating command, which
 * runs here (`SCHEDULE_NODE_CONDITION`), and without a profile, one of this
 * machine's (`SCHEDULE_NODE_PROFILE`). `null` when nothing is refused.
 */
export function scheduleMachineConflict(
  target: ScheduleTarget,
  hasCondition: boolean,
): ScheduleMachineConflict | null {
  if (!runsOnAnotherMachine(target)) return null;
  if (target.kind !== "new_conversation") return "kind";
  if (hasCondition) return "condition";
  if ((target.profile?.trim() ?? "") !== "") return "profile";
  return null;
}
