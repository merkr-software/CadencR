import type { QueryClient } from "@tanstack/react-query";
import type { VirtualSkillPayload } from "@/api/generated";
import type { PlacementState } from "@/hooks/usePlacement";
import { resolveAutoForSend } from "@/lib/mesh/launch-destination";
import { chosenEntry } from "@/lib/mesh/placement";
import {
  AUTO_MACHINE,
  withVirtualSkillMachine,
  type VirtualSkillConfig,
} from "@/lib/virtual-skill-config";

/** Where the wizard's spawned session asks Auto to place it. */
export interface SkillPlacementContext {
  /** The composer's project; Auto is offered only with one. */
  projectId?: number;
  /** The composer's provider, used when the wizard pins none. */
  providerId?: string;
}

/**
 * The configuration with Auto resolved to a concrete machine (`undefined`:
 * this machine), asked right before sending. A refusal is shown and
 * rethrown, so the composer keeps the draft. Only call it when
 * `config.machine` is [`AUTO_MACHINE`].
 */
export async function resolveSkillMachine(
  queryClient: QueryClient,
  skill: VirtualSkillPayload,
  config: VirtualSkillConfig,
  context: SkillPlacementContext,
): Promise<VirtualSkillConfig> {
  const placed = await resolveAutoForSend(queryClient, {
    projectId: context.projectId,
    providerId: config.target?.providerId ?? context.providerId,
    modelId: config.target?.modelId,
  });
  return withVirtualSkillMachine(skill, config, placed.nodeId ?? undefined);
}

/**
 * The configuration as Auto would send it now, for display: the worktree
 * choices and flags of the machine it currently picks. Send asks again.
 */
export function autoLanding(
  skill: VirtualSkillPayload,
  config: VirtualSkillConfig,
  placement: PlacementState | null,
): VirtualSkillConfig {
  if (config.machine !== AUTO_MACHINE || placement?.status !== "ready") return config;
  const chosen = chosenEntry(placement.answer);
  if (!chosen) return config;
  return withVirtualSkillMachine(skill, config, chosen.is_self ? undefined : chosen.node_id);
}
