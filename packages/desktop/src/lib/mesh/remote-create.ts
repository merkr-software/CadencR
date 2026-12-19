import { toast } from "sonner";
import type { CreateFeatureRequest } from "@/api/generated";
import { apiErrorCode, toastError } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import { isAmbiguousFailure, retireLaunchKey } from "./launch-keys";
import {
  createMachineFeature,
  discardMachineLaunch,
  getMachineFeatureByLaunchKey,
} from "./machine-api";
import type { MachineClient } from "./machine-client";

/** What a launch key made on the machine, as it answers it. */
export type LaunchOutcome =
  | { kind: "made"; featureId: number }
  | { kind: "none" }
  /** No answer, or a machine whose build predates launch keys. */
  | { kind: "unknown"; error: unknown };

/** Ask the machine whether a request under `launchKey` created a conversation there. */
export async function lookUpLaunch(
  client: MachineClient,
  launchKey: string,
): Promise<LaunchOutcome> {
  try {
    const feature = await getMachineFeatureByLaunchKey(client, launchKey);
    return { kind: "made", featureId: feature.id };
  } catch (error) {
    if (apiErrorCode(error) === "FEATURE_LAUNCH_KEY_UNKNOWN") return { kind: "none" };
    return { kind: "unknown", error };
  }
}

/** The machine may have created the conversation, and cannot say: never created twice blindly. */
export class LaunchOutcomeUnknownError extends Error {
  constructor(readonly cause: unknown) {
    super(
      translateUi(
        "mesh.start.outcomeUnknown",
        "The other machine did not say whether it created the conversation",
      ),
    );
    this.name = "LaunchOutcomeUnknownError";
  }
}

/**
 * Cancel a launch there: the conversation its key made goes, unless someone
 * already sent a prompt in it. Every client of that machine was told about it
 * when it was made, so another one may have started it meanwhile: it stays
 * then, and so does one this request could not delete (both are told).
 */
export async function discardLaunch(client: MachineClient, launchKey: string): Promise<void> {
  try {
    await discardMachineLaunch(client, launchKey);
  } catch (error) {
    switch (apiErrorCode(error)) {
      case "FEATURE_LAUNCH_KEY_UNKNOWN":
        return;
      case "FEATURE_LAUNCH_IN_USE":
        retireLaunchKey(launchKey);
        toast.info(
          translateUi(
            "mesh.start.discardKeptInUse",
            "The conversation stays on the other machine: a prompt was already sent in it there",
          ),
        );
        return;
      default:
        toastError(
          error,
          translateUi(
            "mesh.start.discardFailed",
            "The unfinished conversation could not be removed from the other machine: delete it from its sidebar",
          ),
        );
    }
  }
}

interface CreateOptions {
  launchKey: string;
  signal: AbortSignal;
}

/**
 * Create the conversation under the launch's key. When the answer is lost,
 * ask the machine what the key made: that conversation is the one, and only
 * a key that made none is sent again. A cancel during the request discards
 * what it made (`discardLaunch`).
 */
export async function createUnderLaunchKey(
  client: MachineClient,
  body: CreateFeatureRequest,
  { launchKey, signal }: CreateOptions,
): Promise<number> {
  const keyed: CreateFeatureRequest = { ...body, launch_key: launchKey };
  try {
    return (await createMachineFeature(client, keyed, signal)).id;
  } catch (error) {
    if (signal.aborted) {
      await discardLaunch(client, launchKey);
      throw error;
    }
    if (!isAmbiguousFailure(error)) throw error;
    const made = await lookUpLaunch(client, launchKey);
    if (made.kind === "made") return made.featureId;
    if (made.kind === "unknown") throw new LaunchOutcomeUnknownError(error);
    // It made none: sending it again cannot make a second one.
    return (await createMachineFeature(client, keyed, signal)).id;
  }
}
