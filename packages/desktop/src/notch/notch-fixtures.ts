import type { NotchAgent } from "@/shared/notch";

/** A listed agent for tests (a waiting one asks for a permission); override what a test is about. */
export function notchAgent(
  featureId: number,
  status: NotchAgent["status"],
  overrides: Partial<NotchAgent> = {},
): NotchAgent {
  return {
    featureId,
    projectId: 1,
    title: `Agent ${featureId}`,
    projectName: "cadencr",
    status,
    pendingKind: status === "question" ? "permission" : null,
    providerLabel: null,
    providerIconSrc: null,
    providerIconMono: false,
    turnStartedAtMs: null,
    lastActivityAtMs: null,
    lastAction: null,
    preview: null,
    unread: false,
    ...overrides,
  };
}
