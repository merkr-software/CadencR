import { translateUi } from "@/lib/i18n/ui";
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
 * The machine the wizard picked, Auto asked right before sending: a node id,
 * or `undefined` for the machine serving this client. A refusal is shown and
 * rethrown, so the composer keeps the draft.
 */
async function pickedSkillMachine(
  queryClient: QueryClient,
  config: VirtualSkillConfig,
  context: SkillPlacementContext,
): Promise<string | undefined> {
  if (config.machine !== AUTO_MACHINE) return config.machine;
  const placed = await resolveAutoForSend(queryClient, {
    projectId: context.projectId,
    providerId: config.target?.providerId ?? context.providerId,
    modelId: config.target?.modelId,
  });
  return placed.nodeId ?? undefined;
}

/**
 * `--machine` as the machine running the prompt reads it: no flag means that
 * machine. The wizard's machines are this client's (`undefined`: the machine
 * serving it, `selfId`); the prompt may run on another (`executing`), where
 * the client's own machine needs its id and that machine none.
 */
export function machineFlagFor(
  picked: string | undefined,
  executing: string | null,
  selfId: string | null,
): string | undefined {
  const target = picked ?? selfId;
  const runner = executing ?? selfId;
  if (target === runner) return undefined;
  // This client's machine, unnamed, read elsewhere: refused rather than run there.
  if (target === null) throw machinesNotLoaded();
  return target;
}

function machinesNotLoaded(): Error {
  return new Error(
    translateUi(
      "mesh.launch.registryUnavailable",
      "Your other machines could not be loaded, so the conversation was not started: {{why}}",
      {
        why: translateUi(
          "mesh.launch.registryNotLoaded",
          "the list of machines has not loaded yet",
        ),
      },
    ),
  );
}

/**
 * The configuration to write for a send: Auto resolved, and the machine (with
 * its worktree choices) relative to `executing`, the machine that will run
 * the prompt (null: the one serving this client).
 */
export async function resolveSkillMachine(
  queryClient: QueryClient,
  skill: VirtualSkillPayload,
  config: VirtualSkillConfig,
  context: SkillPlacementContext & { executing: string | null; selfId: string | null },
): Promise<VirtualSkillConfig> {
  const picked = await pickedSkillMachine(queryClient, config, context);
  return withVirtualSkillMachine(
    skill,
    { ...config, machine: picked },
    machineFlagFor(picked, context.executing, context.selfId),
  );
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
