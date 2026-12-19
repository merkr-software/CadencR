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

/** A key alone, or with what the launch makes there (`madeFor`). */
const STORED_KEY = z.union([
  z.string().uuid(),
  z.object({ key: z.string().uuid(), madeFor: z.string() }),
]);

/**
 * The launch key of the composer of `featureId` (this machine's empty
 * conversation) for `to`. `madeFor` names what the launch makes there (its
 * branch and worktree): once it changes, sending again is another launch, so
 * it gets another key and never reopens what the earlier one made.
 */
export function launchKeyFor(featureId: number, to: LaunchDestination, madeFor?: string): string {
  const stored = readLocalJson(storageKey(featureId, to), STORED_KEY, () =>
    translateUi(
      "mesh.start.launchKeyUnreadable",
      "This launch's identity could not be read; a new one is used",
    ),
  );
  // A key kept without `madeFor` (an older build) is this launch's: it may
  // have made a conversation already. It is kept with `madeFor` from now on.
  const held = typeof stored === "string" ? { key: stored, madeFor: undefined } : stored;
  const key =
    held && (held.madeFor === madeFor || held.madeFor === undefined)
      ? held.key
      : crypto.randomUUID();
  if (held?.key !== key || held.madeFor !== madeFor) {
    writeLocalJson(
      storageKey(featureId, to),
      madeFor === undefined ? key : { key, madeFor },
      notKept,
    );
  }
  return key;
}

/**
 * The conversation `key` made is someone else's now (another client sent a
 * prompt in it): the composer that holds it sends its next launch under
 * another key, never into that conversation.
 */
export function retireLaunchKey(key: string): void {
  for (const name of Object.keys(localStorage)) {
    if (!name.startsWith(STORAGE_PREFIX)) continue;
    const stored = readLocalJson(name, STORED_KEY, () => "");
    const held = typeof stored === "string" ? stored : stored?.key;
    if (held === key) localStorage.removeItem(name);
  }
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
