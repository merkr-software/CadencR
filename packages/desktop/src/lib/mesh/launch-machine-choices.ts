import type { MeshNode, PlacementAnswer, PlacementEntry, Project } from "@/api/generated";
import { isMachineReachable } from "@/lib/mesh/machine-state";
import type { RegistryMachine } from "@/stores/machine-registry-store";

/**
 * Why a machine cannot take the new conversation now:
 * - `offline`: it does not answer now; it can still be picked, and the
 *   prompt waits in the launch queue until it is back (`canQueueFor`);
 * - `unreachable`: it answers the mesh but not this client (certificate, token);
 * - `no_origin`: the project has no git remote, so the machine cannot get it.
 */
export type LaunchBlock = "offline" | "unreachable" | "no_origin";

/** Whether the selected provider can run there, as the machine last probed it. */
export type ProviderReadiness = "ready" | "not_installed" | "signed_out" | "unknown";

/** One machine of a new conversation's picker; "Auto" comes before them. */
export interface LaunchMachineChoice {
  nodeId: string;
  name: string;
  /** The machine this client is served by: the desktop's own, or the page's on a phone. */
  isSelf: boolean;
  block: LaunchBlock | null;
  provider: ProviderReadiness;
  /** The selected provider's name, as that machine lists it. */
  providerLabel: string | null;
  /** Where Auto ranks it and why, once placement answered. */
  placement: PlacementEntry | null;
}

export interface LaunchChoicesInput {
  selfId: string | null;
  peerIds: readonly string[];
  machines: Readonly<Record<string, RegistryMachine>>;
  /** `GET /api/mesh/nodes` from this client's machine: each machine's capabilities. */
  nodes: readonly MeshNode[] | undefined;
  /** The project has an origin other machines can clone. */
  hasOrigin: boolean;
  /** The provider selected in the composer. */
  providerId: string | null;
  /** Auto's last answer, when it was asked. */
  placement?: PlacementAnswer;
}

/**
 * This machine first, then the other paired machines in the bundle's order.
 * Offline and unreachable ones stay listed (disabled), so the user sees why.
 */
/** Another machine can get the project: its identity finds it there, its URL clones it. */
export function projectHasOrigin(
  project: Pick<Project, "origin_url" | "origin_identity"> | undefined,
): boolean {
  return Boolean(project?.origin_url && project.origin_identity);
}

export function launchMachineChoices(input: LaunchChoicesInput): LaunchMachineChoice[] {
  const ids = input.selfId === null ? input.peerIds : [input.selfId, ...input.peerIds];
  const choices: LaunchMachineChoice[] = [];
  for (const nodeId of ids) {
    const machine = input.machines[nodeId];
    if (!machine) continue;
    const node = input.nodes?.find((candidate) => candidate.id === nodeId);
    choices.push({
      nodeId,
      name: machine.name,
      isSelf: machine.isSelf,
      block: machine.isSelf ? null : peerBlock(machine, input.hasOrigin),
      provider: providerReadiness(node, input.providerId),
      providerLabel:
        node?.capabilities?.providers.find((candidate) => candidate.id === input.providerId)
          ?.label ?? null,
      placement: input.placement?.ranked.find((entry) => entry.node_id === nodeId) ?? null,
    });
  }
  return choices;
}

function peerBlock(machine: RegistryMachine, hasOrigin: boolean): LaunchBlock | null {
  // Offline, it gets the project by its remote once back: without one it never can.
  if (machine.connection === "offline") return hasOrigin ? "offline" : "no_origin";
  if (!isMachineReachable(machine.connection) || machine.baseUrl === null) return "unreachable";
  if (!hasOrigin) return "no_origin";
  return null;
}

/** An offline machine picked explicitly: the first prompt waits for it in the launch queue. */
export function canQueueFor(choice: Pick<LaunchMachineChoice, "block">): boolean {
  return choice.block === "offline";
}

/** The selected provider on a machine: installed and signed in, as its last probe said. */
export function providerReadiness(
  node: MeshNode | undefined,
  providerId: string | null,
): ProviderReadiness {
  if (!providerId || !node?.capabilities) return "unknown";
  const provider = node.capabilities.providers.find((candidate) => candidate.id === providerId);
  if (!provider || !provider.installed) return "not_installed";
  if (provider.authenticated === false) return "signed_out";
  return provider.authenticated === true ? "ready" : "unknown";
}

/**
 * The picked machine, else the one this client is served by: the desktop's
 * own machine, or on a phone the machine serving the page (`selfId`).
 */
export function selectedLaunchChoice(
  choices: readonly LaunchMachineChoice[],
  targetNodeId: string | undefined,
  selfId: string | null,
): LaunchMachineChoice | undefined {
  const id = targetNodeId ?? selfId;
  return choices.find((choice) => choice.nodeId === id) ?? choices[0];
}
