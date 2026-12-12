import type { QueuedLaunch } from "@/api/generated";

/** How long a delivered launch stands in for its conversation before that machine lists it. */
export const DELIVERED_GRACE_MS = 10 * 60_000;

/**
 * The launches a project's sidebar shows, oldest first: those waiting, being
 * sent or failed, and a delivered one until its conversation shows up among
 * the other machines' rows (`remoteUuids`), for a while at most. Cancelled
 * and replaced ones are gone.
 */
export function pendingLaunchRows(
  launches: readonly QueuedLaunch[] | undefined,
  projectId: number,
  remoteUuids: ReadonlySet<string>,
  now: number,
): QueuedLaunch[] {
  if (!launches) return [];
  return launches
    .filter((launch) => launch.project_id === projectId && isShown(launch, remoteUuids, now))
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
}

function isShown(launch: QueuedLaunch, remoteUuids: ReadonlySet<string>, now: number): boolean {
  switch (launch.state) {
    case "waiting":
    case "delivering":
    case "failed":
      return true;
    case "delivered": {
      const uuid = launch.delivered_conversation_uuid;
      if (uuid && remoteUuids.has(uuid)) return false;
      return now - Date.parse(launch.updated_at) < DELIVERED_GRACE_MS;
    }
    case "cancelled":
    case "skipped":
      return false;
  }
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
