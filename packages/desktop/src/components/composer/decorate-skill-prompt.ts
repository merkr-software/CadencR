import type { QueryClient } from "@tanstack/react-query";
import { agentCatalogQueryOptions } from "@/api/agentRuntime";
import type { VirtualSkillPayload } from "@/api/generated";
import { executingMachine, sharedLaunchPlan } from "@/lib/mesh/launch-plan";
import {
  applyVirtualSkillConfig,
  AUTO_MACHINE,
  offersVirtualSkillMachine,
  type VirtualSkillConfig,
} from "@/lib/virtual-skill-config";
import { virtualSkillCommandOf } from "@/lib/virtual-skill-flags";
import { reconcileMembers } from "@/lib/virtual-skill-members";
import { availableCatalogProviders } from "@/shared/models";
import { useMachineRegistryStore } from "@/stores/machine-registry-store";
import { remoteSessionNode } from "@/stores/ws-session-targets";
import { resolveSkillMachine, type SkillPlacementContext } from "./resolve-skill-machine";

interface DecorateInput {
  skill: VirtualSkillPayload;
  config: VirtualSkillConfig;
  placement: SkillPlacementContext & { wsSessionId?: string };
}

/** The flags written for the machine that will read the prompt. */
export function decorateForSend(
  queryClient: QueryClient,
  outgoing: string,
  { skill, config, placement }: DecorateInput,
): string | Promise<string> {
  if (virtualSkillCommandOf(outgoing) !== skill.command) return outgoing;
  if (skill.parameters.members)
    return decorateMembers(queryClient, outgoing, skill, config, placement);
  // The conversation itself may start on another machine (its plan, shared
  // with the send) or live there (a remote conversation): that machine
  // reads the flags.
  const sessionId = offersVirtualSkillMachine(skill) ? placement.wsSessionId : undefined;
  const plan = sessionId ? sharedLaunchPlan(sessionId) : null;
  const host = sessionId ? remoteSessionNode(sessionId) : null;
  if (!plan && host === null && config.machine !== AUTO_MACHINE) {
    return applyVirtualSkillConfig(outgoing, skill, config);
  }
  return (async () => {
    const executing = (plan ? executingMachine(await plan) : null) ?? host;
    const { selfId } = useMachineRegistryStore.getState();
    const resolved = await resolveSkillMachine(queryClient, skill, config, {
      ...placement,
      executing,
      selfId,
    });
    return applyVirtualSkillConfig(outgoing, skill, resolved);
  })();
}

/**
 * Members run where their conversation does. One that starts on another machine
 * was configured from this one's agents: those it does not have are replaced.
 */
function decorateMembers(
  queryClient: QueryClient,
  outgoing: string,
  skill: VirtualSkillPayload,
  config: VirtualSkillConfig,
  { wsSessionId }: DecorateInput["placement"],
): string | Promise<string> {
  const plan = wsSessionId ? sharedLaunchPlan(wsSessionId) : null;
  if (!plan) return applyVirtualSkillConfig(outgoing, skill, config);
  return (async () => {
    const machine = executingMachine(await plan);
    const members = machine ? await membersOn(queryClient, skill, config, machine) : config.members;
    return applyVirtualSkillConfig(outgoing, skill, { ...config, members });
  })();
}

async function membersOn(
  queryClient: QueryClient,
  { parameters }: VirtualSkillPayload,
  { members }: VirtualSkillConfig,
  machine: string,
): Promise<VirtualSkillConfig["members"]> {
  if (!parameters.members) return members;
  try {
    const catalog = await queryClient.fetchQuery({
      ...agentCatalogQueryOptions({ machine }),
      retry: false,
    });
    return reconcileMembers(
      members,
      parameters.members,
      availableCatalogProviders(catalog.providers),
    );
  } catch {
    // An offline machine's launch is queued: it gets the members as picked, and
    // the conversation there reports any it cannot start.
    return members;
  }
}
