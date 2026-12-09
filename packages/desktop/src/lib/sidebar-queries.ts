/**
 * Query options shared by every sidebar surface reading the same per-project
 * lists (project sections, pinned rows): identical keys and options mean one
 * cache entry and one polling cadence instead of drifting copies.
 */
export const FEATURE_WORKTREES_STALE_MS = 5 * 60 * 1000;
export const FEATURE_ACTIVITY_ERROR_TOAST_ID = "sidebar-activity-load-error";

/**
 * Cadence of the sidebar's shell and port badges while one can appear between
 * two events: an agent is working, a terminal is open in this window, or a
 * badge is already shown.
 */
export const SIDEBAR_LIVE_POLL_MS = 10_000;
/**
 * Cadence at rest: no agent busy (for one poll after the last one), no
 * terminal open in this window, no shell or port shown. Only a terminal opened
 * on another device or a server started outside Cadencr can raise a badge
 * then, and shows within this delay. Each poll wakes the renderer, the network
 * process, the main process and the service (lists the process table).
 */
export const SIDEBAR_REST_POLL_MS = 60_000;

/** The sidebar badge poll interval for a query whose last answer `shows` a badge. */
export function sidebarPollInterval(live: boolean, shows: boolean): number {
  return live || shows ? SIDEBAR_LIVE_POLL_MS : SIDEBAR_REST_POLL_MS;
}

export function featureActivityParams(projectId: number) {
  return { project_id: projectId, include_archived: true } as const;
}
