import type { NotchNotification, NotchSnapshot } from "@/shared/notch";

/*
 * A permission or question peek only matters while its agent waits on the
 * user. Once they answer it — in the app, or anywhere else — it leaves.
 * News kept for a user who was away can also be overtaken before they are back.
 */

/**
 * Features whose agent waited on the user in `previous` and, still listed in
 * `next`, no longer does. A missing agent proves nothing: an empty snapshot
 * (activity digest failing, app reloading) must not retract live requests.
 */
export function answeredFeatureIds(previous: NotchSnapshot, next: NotchSnapshot): Set<number> {
  const waited = new Set<number>();
  for (const agent of previous.agents) {
    if (agent.status === "question") waited.add(agent.featureId);
  }
  const answered = new Set<number>();
  for (const agent of next.agents) {
    if (agent.status !== "question" && waited.has(agent.featureId)) answered.add(agent.featureId);
  }
  return answered;
}

/** A permission or question peek about one of the `answered` features. */
export function isAnsweredPeek(
  notification: NotchNotification,
  answered: ReadonlySet<number>,
): boolean {
  return (
    notification.status === "needs_input" &&
    notification.featureId != null &&
    answered.has(notification.featureId)
  );
}

/** The queue without the peeks those answers settled — the same array when none was. */
export function withoutAnsweredPeeks(
  queue: NotchNotification[],
  answered: ReadonlySet<number>,
): NotchNotification[] {
  if (answered.size === 0) return queue;
  const kept = queue.filter((notification) => !isAnsweredPeek(notification, answered));
  return kept.length === queue.length ? queue : kept;
}

/** The queue without the "done" and "failed" peeks of agents at work again. */
export function withoutOvertakenPeeks(
  queue: NotchNotification[],
  { agents }: NotchSnapshot,
): NotchNotification[] {
  const running = new Set<number | null>();
  for (const agent of agents) if (agent.status === "running") running.add(agent.featureId);
  return queue.filter(
    ({ status, featureId }) => status === "needs_input" || !running.has(featureId),
  );
}
