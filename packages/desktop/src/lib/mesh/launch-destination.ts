import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  getGetProjectSettingsQueryOptions,
  type PlacementAnswer,
  type PlacementSummary,
} from "@/api/generated";
import { toastError } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import { useLaunchMachineStore } from "@/stores/launch-machine-store";
import {
  useMachineRegistryStore,
  type MachineRegistryState,
} from "@/stores/machine-registry-store";
import {
  chosenEntry,
  exclusionsLine,
  hasPreferredMachine,
  placementSummary,
  resolvePlacement,
  unreachableMachineIds,
} from "./placement";

/** Where a new conversation's first prompt goes. */
export type LaunchDestination =
  | { kind: "here" }
  | { kind: "machine"; nodeId: string }
  /** A machine picked while offline: the prompt waits in the launch queue. */
  | { kind: "queue"; nodeId: string }
  | { kind: "auto" };

/**
 * The composer's pick, else Auto when the project has a preferred machine,
 * else this machine. A picked machine unpaired since, or no other machine at
 * all, is this machine; one offline at send time is queued for.
 */
export function launchDestination(featureId: number, pinned: boolean): LaunchDestination {
  const registry = useMachineRegistryStore.getState();
  if (registry.peerIds.length === 0) return { kind: "here" };
  const target = useLaunchMachineStore.getState().targets[featureId];
  if (!target) return pinned ? { kind: "auto" } : { kind: "here" };
  if (target.kind === "auto") return target;
  if (!isPairedPeer(registry, target.nodeId)) return { kind: "here" };
  if (isQueueTarget(registry, target.nodeId)) return { kind: "queue", nodeId: target.nodeId };
  return { kind: "machine", nodeId: target.nodeId };
}

type RegistryView = Pick<MachineRegistryState, "selfId" | "peerIds" | "machines">;

function isPairedPeer(registry: RegistryView, nodeId: string): boolean {
  return nodeId !== registry.selfId && registry.peerIds.includes(nodeId);
}

/** A paired machine, picked while offline: its prompt goes to the launch queue. */
export function isQueueTarget(registry: RegistryView, nodeId: string): boolean {
  return isPairedPeer(registry, nodeId) && registry.machines[nodeId]?.connection === "offline";
}

/**
 * [`launchDestination`] at send time. The project's pin is read only when
 * the composer picked nothing and another machine is paired, from the cache
 * the picker reads when it has it; a failed read is shown and rethrown, so
 * the composer keeps the draft.
 */
export async function resolveLaunchDestination(
  queryClient: QueryClient,
  featureId: number,
  projectId: number,
): Promise<LaunchDestination> {
  const picked = useLaunchMachineStore.getState().targets[featureId] !== undefined;
  const paired = useMachineRegistryStore.getState().peerIds.length > 0;
  if (picked || !paired) return launchDestination(featureId, false);
  try {
    const settings = await queryClient.ensureQueryData(
      getGetProjectSettingsQueryOptions(projectId),
    );
    return launchDestination(featureId, hasPreferredMachine(settings));
  } catch (error) {
    toastError(
      error,
      translateUi("mesh.placement.pinUnread", "Couldn't read this project's preferred machine"),
    );
    throw error;
  }
}

/** Auto found no machine that can take the conversation; the message says why. */
export class PlacementBlockedError extends Error {
  readonly answer: PlacementAnswer;

  constructor(answer: PlacementAnswer) {
    super(
      translateUi(
        "mesh.placement.noEligibleSend",
        "No machine can take this conversation: {{why}}. Pick a machine instead.",
        { why: exclusionsLine(answer, translateUi) },
      ),
    );
    this.name = "PlacementBlockedError";
    this.answer = answer;
  }
}

export interface AutoPlacement {
  /** Null: this machine (the one serving this client). */
  nodeId: string | null;
  summary: PlacementSummary;
}

/**
 * Ask where Auto runs the conversation now, for the provider about to be
 * used. Throws [`PlacementBlockedError`] when every machine is excluded.
 */
export async function resolveAutoPlacement(
  queryClient: QueryClient,
  input: { projectId: number; providerId: string; modelId?: string | null },
): Promise<AutoPlacement> {
  const { peerIds, machines } = useMachineRegistryStore.getState();
  const answer = await resolvePlacement(queryClient, {
    ...input,
    excluded: unreachableMachineIds(peerIds, machines),
  });
  const entry = chosenEntry(answer);
  const summary = placementSummary(answer);
  if (!entry || !summary) throw new PlacementBlockedError(answer);
  return { nodeId: entry.is_self ? null : entry.node_id, summary };
}

/**
 * [`resolveAutoPlacement`] for a send: without a provider, or when no
 * machine can take it or the service cannot answer, the user is told why and
 * the error is rethrown so the composer keeps the draft.
 */
export async function resolveAutoForSend(
  queryClient: QueryClient,
  input: { projectId: number | undefined; providerId: string | undefined; modelId?: string | null },
): Promise<AutoPlacement> {
  const { projectId, providerId } = input;
  if (projectId === undefined || !providerId) {
    const error = new Error(
      projectId === undefined
        ? translateUi("mesh.placement.noProject", "Auto chooses a machine for a project only.")
        : translateUi("mesh.placement.noProvider", "Pick an agent before Auto chooses a machine."),
    );
    toast.error(error.message);
    throw error;
  }
  try {
    return await resolveAutoPlacement(queryClient, {
      projectId,
      providerId,
      modelId: input.modelId,
    });
  } catch (error) {
    // A blocked placement's message says why; `toastError` shows it as is.
    toastError(
      error,
      translateUi("mesh.placement.failed", "Couldn't choose a machine for this conversation"),
    );
    throw error;
  }
}
