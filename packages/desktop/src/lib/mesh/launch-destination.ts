import type { QueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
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
import { settleDeviceBundle } from "./machine-registry";

/** Where a new conversation's first prompt goes. */
export type LaunchDestination =
  | { kind: "here" }
  | { kind: "machine"; nodeId: string }
  /** A machine picked while offline: the prompt waits in the launch queue. */
  | { kind: "queue"; nodeId: string }
  | { kind: "auto" };

/** The machine picked for this conversation left the mesh: the user picks again. */
export class LaunchTargetGoneError extends Error {
  constructor() {
    super(
      translateUi(
        "mesh.launch.targetGone",
        "The machine picked for this conversation is no longer paired: pick where it runs again.",
      ),
    );
    this.name = "LaunchTargetGoneError";
  }
}

/**
 * The composer's pick, else Auto when the project has a preferred machine,
 * else this machine. A picked machine unpaired since throws
 * [`LaunchTargetGoneError`]: the prompt never runs here in its place. One
 * offline at send time is queued for. Read once the bundle has loaded.
 */
export function launchDestination(featureId: number, pinned: boolean): LaunchDestination {
  const registry = useMachineRegistryStore.getState();
  const paired = registry.peerIds.length > 0;
  const target = useLaunchMachineStore.getState().targets[featureId];
  if (!target) return pinned && paired ? { kind: "auto" } : { kind: "here" };
  // Auto alone in its mesh can only choose this machine.
  if (target.kind === "auto") return paired ? target : { kind: "here" };
  if (target.nodeId === registry.selfId) return { kind: "here" };
  if (!isPairedPeer(registry, target.nodeId)) throw new LaunchTargetGoneError();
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

/** The project's preferred machine, from the cache the picker reads when it has it. */
async function projectPrefersAMachine(
  queryClient: QueryClient,
  projectId: number,
): Promise<boolean> {
  try {
    const settings = await queryClient.ensureQueryData(
      getGetProjectSettingsQueryOptions(projectId),
    );
    return hasPreferredMachine(settings);
  } catch (error) {
    toastError(
      error,
      translateUi("mesh.placement.pinUnread", "Couldn't read this project's preferred machine"),
      { projectId },
    );
    throw error;
  }
}

/**
 * [`launchDestination`] at send time. Nothing picked and no preferred
 * machine is this machine, whatever the bundle's state. Anything else (a
 * pick, a preferred machine) waits for the bundle: while it loads the send
 * waits, and when it failed, or the pick is gone, the user is told and this
 * rejects, so the composer keeps the draft instead of running it here.
 */
export async function resolveLaunchDestination(
  queryClient: QueryClient,
  featureId: number,
  projectId: number,
): Promise<LaunchDestination> {
  const target = useLaunchMachineStore.getState().targets[featureId];
  const picked = target !== undefined;
  const registry = useMachineRegistryStore.getState();
  if (!picked && registry.bundle === "ready" && registry.peerIds.length === 0) {
    return { kind: "here" };
  }
  // This machine, picked by name: no other machine's state is needed.
  if (target?.kind === "machine" && target.nodeId === registry.selfId) return { kind: "here" };
  const pinned = !picked && (await projectPrefersAMachine(queryClient, projectId));
  if (!picked && !pinned) return { kind: "here" };
  await settleDeviceBundle();
  try {
    const { bundle, bundleProblem } = useMachineRegistryStore.getState();
    if (bundle !== "ready") {
      throw new Error(
        translateUi(
          "mesh.launch.registryUnavailable",
          "Your other machines could not be loaded, so the conversation was not started: {{why}}",
          {
            why:
              bundleProblem ??
              translateUi(
                "mesh.launch.registryNotLoaded",
                "the list of machines has not loaded yet",
              ),
          },
        ),
      );
    }
    return launchDestination(featureId, pinned);
  } catch (error) {
    toastError(error, translateUi("mesh.launch.notStarted", "The conversation was not started"), {
      projectId,
      featureId,
    });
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
    toast.error(error.message, { scope: { projectId } });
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
      { projectId },
    );
    throw error;
  }
}
