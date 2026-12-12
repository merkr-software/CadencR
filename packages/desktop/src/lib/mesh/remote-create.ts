import type { CreateFeatureRequest, Feature } from "@/api/generated";
import { apiErrorCode } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import { isAmbiguousFailure } from "./launch-keys";
import { createMachineFeature } from "./machine-api";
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
    const feature = await client.get<Feature>(
      `/api/features/by-launch-key/${encodeURIComponent(launchKey)}`,
    );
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

interface CreateOptions {
  launchKey: string;
  signal: AbortSignal;
  /** Delete a conversation the machine made for a start that was cancelled meanwhile. */
  discard: (featureId: number) => Promise<void>;
}

/**
 * Create the conversation under the launch's key. When the answer is lost,
 * ask the machine what the key made: that conversation is the one, and only
 * a key that made none is sent again. A cancel during the request deletes
 * what it made.
 */
export async function createUnderLaunchKey(
  client: MachineClient,
  body: CreateFeatureRequest,
  { launchKey, signal, discard }: CreateOptions,
): Promise<number> {
  const keyed: CreateFeatureRequest = { ...body, launch_key: launchKey };
  try {
    return (await createMachineFeature(client, keyed, signal)).id;
  } catch (error) {
    if (signal.aborted) {
      const made = await lookUpLaunch(client, launchKey);
      if (made.kind === "made") await discard(made.featureId);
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
