import type { QueuedLaunch } from "@/api/generated";

/** How long a delivered launch stands in for its conversation before that machine lists it. */
export const DELIVERED_GRACE_MS = 10 * 60_000;

/**
 * The launches a project's sidebar shows, oldest first: those waiting, being
 * sent or failed, and a delivered one until its conversation shows up among
 * the other machines' rows (`remoteUuids`), for a while at most. A delivered
 * one whose first prompt did not start (or is not known to have) stays until
 * dismissed here (`dismissed`): its conversation is empty, its prompt only
 * on this row. Cancelled and replaced ones are gone.
 */
export function pendingLaunchRows(
  launches: readonly QueuedLaunch[] | undefined,
  projectId: number,
  remoteUuids: ReadonlySet<string>,
  now: number,
  dismissed: ReadonlySet<string> = new Set(),
): QueuedLaunch[] {
  if (!launches) return [];
  return launches
    .filter(
      (launch) => launch.project_id === projectId && isShown(launch, remoteUuids, now, dismissed),
    )
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
}

/**
 * Delivered, but its first prompt did not start there
 * (`MESH_LAUNCH_PROMPT_NOT_STARTED`) or never said it did
 * (`MESH_LAUNCH_PROMPT_UNCONFIRMED`): the conversation exists without it.
 */
export function deliveredWithoutPrompt(
  launch: Pick<QueuedLaunch, "state" | "last_error">,
): boolean {
  return launch.state === "delivered" && launch.last_error != null;
}

function isShown(
  launch: QueuedLaunch,
  remoteUuids: ReadonlySet<string>,
  now: number,
  dismissed: ReadonlySet<string>,
): boolean {
  switch (launch.state) {
    case "waiting":
    case "delivering":
    case "failed":
      return true;
    case "delivered": {
      if (deliveredWithoutPrompt(launch)) return !dismissed.has(launch.uuid);
      const uuid = launch.delivered_conversation_uuid;
      if (uuid && remoteUuids.has(uuid)) return false;
      return now - Date.parse(launch.updated_at) < DELIVERED_GRACE_MS;
    }
    case "cancelled":
    case "skipped":
      return false;
  }
}

/**
 * When the next delivered launch shown stops standing in for its
 * conversation, if any: the sidebar re-reads its rows then.
 */
export function nextDeliveredExpiry(
  launches: readonly QueuedLaunch[] | undefined,
  now: number,
): number | null {
  let next: number | null = null;
  for (const launch of launches ?? []) {
    if (launch.state !== "delivered" || deliveredWithoutPrompt(launch)) continue;
    const expiry = Date.parse(launch.updated_at) + DELIVERED_GRACE_MS;
    if (expiry > now && (next === null || expiry < next)) next = expiry;
  }
  return next;
}

/** Nothing has left for the machine yet, or it failed: the launch can be cancelled. */
export function canCancelLaunch(launch: Pick<QueuedLaunch, "state" | "sent">): boolean {
  if (launch.state === "failed") return true;
  return (launch.state === "waiting" || launch.state === "delivering") && !launch.sent;
}

/** The launch's title: the first line of its prompt when it has none. */
export function launchTitle(launch: Pick<QueuedLaunch, "title" | "prompt">): string {
  const title = launch.title?.trim();
  if (title) return title;
  const line = launch.prompt.split("\n").find((candidate) => candidate.trim() !== "");
  return (line ?? launch.prompt).trim();
}
