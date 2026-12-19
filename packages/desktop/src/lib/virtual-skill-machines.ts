/**
 * The machines of the mesh a `/cadencr:*` skill's session can run on, in the
 * order the skill wizard offers them: Auto's ranking when the placement
 * service answered (eligible machines best first, then excluded ones), else
 * this machine, then the peers that can take it by name, then the others by
 * name, each with why it cannot.
 */
import type { ExclusionCode, MeshNode, PlacementAnswer, ReasonCode } from "@/api/generated";

/** Why a machine of the mesh cannot take the session now. */
export type SkillMachineUnavailable = "unpaired" | "offline" | "cannotRun";

/** The pinned provider, as the machine reports it, when it would not run there. */
export interface SkillMachineProviderGap {
  label: string;
  reason: "notInstalled" | "signedOut";
}

export interface SkillMachineOption {
  id: string;
  name: string;
  isSelf: boolean;
  unavailable: SkillMachineUnavailable | null;
  providerGap: SkillMachineProviderGap | null;
  /** Why Auto leaves it out; empty when eligible or not ranked. Disables a peer. */
  exclusions: readonly ExclusionCode[];
  /** Why Auto ranks it where it does, once ranked. */
  reasons: readonly ReasonCode[];
}

export function skillMachineOptions(
  nodes: readonly MeshNode[],
  providerId: string | undefined,
  placement?: PlacementAnswer,
): SkillMachineOption[] {
  const options = nodes.map((node): SkillMachineOption => {
    const entry = placement?.ranked.find((ranked) => ranked.node_id === node.id);
    return {
      id: node.id,
      name: node.name,
      isSelf: node.is_self,
      unavailable: unavailability(node),
      providerGap: providerId ? providerGap(node, providerId) : null,
      exclusions: entry && !entry.eligible ? entry.exclusions : [],
      reasons: entry?.reasons ?? [],
    };
  });
  if (placement) {
    const rank = (option: SkillMachineOption): number => {
      const index = placement.ranked.findIndex((entry) => entry.node_id === option.id);
      return index < 0 ? placement.ranked.length : index;
    };
    return options.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  }
  const rank = (option: SkillMachineOption): number => {
    if (option.isSelf) return 0;
    return option.unavailable ? 2 : 1;
  };
  return options.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/**
 * A peer the session cannot be sent to now (offline, not paired, cannot run
 * sessions); this machine always stays selectable. Auto's exclusions only
 * warn: picking a machine by hand stays the user's call, as in the launch
 * picker.
 */
export function isSkillMachineDisabled(option: SkillMachineOption): boolean {
  return !option.isSelf && option.unavailable !== null;
}

function unavailability(node: MeshNode): SkillMachineUnavailable | null {
  if (node.is_self) return null;
  if (!node.linked) return "unpaired";
  if (!node.online) return "offline";
  if (node.capabilities?.can_execute === false) return "cannotRun";
  return null;
}

function providerGap(node: MeshNode, providerId: string): SkillMachineProviderGap | null {
  const provider = node.capabilities?.providers.find((entry) => entry.id === providerId);
  // An unprobed machine or provider says nothing either way.
  if (!provider) return null;
  if (!provider.installed) return { label: provider.label, reason: "notInstalled" };
  if (provider.authenticated === false) return { label: provider.label, reason: "signedOut" };
  return null;
}
