import { isAxiosError } from "axios";
import { z } from "zod";
import { translateUi } from "@/lib/i18n/ui";
import { readLocalJson, writeLocalJson } from "@/lib/local-json";

/**
 * The identity of a launch from this composer to another machine, or to the
 * launch queue: the same for every attempt until one succeeds, kept across a
 * reload. A request whose answer was lost is then repeated under the same
 * key and finds what the first one made (`POST /api/features {launch_key}`,
 * `POST /api/mesh/queue {uuid}`) instead of making it twice.
 */
const STORAGE_PREFIX = "cadencr:launch-key:";

/**
 * Where a launch goes: a machine directly, or this machine's queue for one.
 * Each has its own key, so what an unanswered attempt made on one machine is
 * never taken for a launch sent elsewhere afterwards.
 */
export interface LaunchDestination {
  via: "machine" | "queue";
  nodeId: string;
}

function storageKey(featureId: number, to: LaunchDestination): string {
  return `${STORAGE_PREFIX}${featureId}:${to.via}:${to.nodeId}`;
}

function notKept(): string {
  return translateUi(
    "mesh.start.launchKeyNotKept",
    "Couldn't keep this launch's identity on this device: after a reload, sending again may start it twice",
  );
}

/** The launch key of the composer of `featureId` (this machine's empty conversation) for `to`. */
export function launchKeyFor(featureId: number, to: LaunchDestination): string {
  const stored = readLocalJson(storageKey(featureId, to), z.string().uuid(), () =>
    translateUi(
      "mesh.start.launchKeyUnreadable",
      "This launch's identity could not be read; a new one is used",
    ),
  );
  if (stored) return stored;
  const key = crypto.randomUUID();
  writeLocalJson(storageKey(featureId, to), key, notKept);
  return key;
}

/** The launch went through: the next one from this composer is another launch. */
export function forgetLaunchKey(featureId: number, to: LaunchDestination): void {
  writeLocalJson(storageKey(featureId, to), null, notKept);
}

/**
 * A failed request whose effect is unknown: no answer came (the connection
 * dropped, it timed out) or the machine failed while answering. A refusal
 * (4xx) or a cancel is known not to need reconciling.
 */
export function isAmbiguousFailure(error: unknown): boolean {
  if (!isAxiosError(error)) return false;
  if (error.code === "ERR_CANCELED") return false;
  const status = error.response?.status;
  return status === undefined || status >= 500;
}
