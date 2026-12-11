/**
 * The machines of the mesh a `/cadencr:*` skill's session can run on, in the
 * order the skill wizard offers them: this machine, then the peers that can
 * take it by name, then the others by name, each with why it cannot.
 */
import type { MeshNode } from "@/api/generated";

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
}

export function skillMachineOptions(
  nodes: readonly MeshNode[],
  providerId: string | undefined,
): SkillMachineOption[] {
  const options = nodes.map((node): SkillMachineOption => ({
    id: node.id,
    name: node.name,
    isSelf: node.is_self,
    unavailable: unavailability(node),
    providerGap: providerId ? providerGap(node, providerId) : null,
  }));
  const rank = (option: SkillMachineOption): number => {
    if (option.isSelf) return 0;
    return option.unavailable ? 2 : 1;
  };
  return options.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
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
