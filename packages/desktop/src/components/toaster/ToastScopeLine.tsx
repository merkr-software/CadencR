import { memo, type ReactElement } from "react";

import { ProjectBadge } from "@/components/ProjectBadge";
import { cachedFeature, cachedProject } from "@/lib/cached-features";
import type { ToastScope } from "@/lib/toast/types";
import { wsSessionIdFromFeature } from "@/lib/ws-session-id";
import { useWsSessionStore } from "@/stores/ws-session-store";

interface ResolvedScope {
  projectId: number;
  project: string;
  conversation?: string;
}

/**
 * Where the toast's work ran: the project's logo or color dot, its name, and
 * the conversation's title when it belongs to one.
 *
 * Read from what is already loaded, never fetched: with nothing loaded the line
 * is left out (the sidebar keeps projects and active conversations loaded, so
 * rarely).
 */
export const ToastScopeLine = memo(function ToastScopeLine({
  scope,
}: {
  scope: ToastScope;
}): ReactElement | null {
  const resolved = resolveScope(scope);
  if (!resolved) return null;
  return (
    <div className="toast-scope">
      <ProjectBadge projectId={resolved.projectId} size="xs" />
      <span className="toast-scope-project">{resolved.project}</span>
      {resolved.conversation && (
        <>
          <span aria-hidden>·</span>
          <span className="toast-scope-conversation">{resolved.conversation}</span>
        </>
      )}
    </div>
  );
});

/**
 * Kept for as long as the toast: archiving a conversation takes it out of the
 * lists while its toast is still up, and folding the phone's toasts mounts this
 * line again.
 */
const resolvedScopes = new WeakMap<ToastScope, ResolvedScope>();

function resolveScope(scope: ToastScope): ResolvedScope | null {
  const known = resolvedScopes.get(scope);
  if (known) return known;
  const resolved = readScope(scope);
  if (resolved) resolvedScopes.set(scope, resolved);
  return resolved;
}

function readScope({ projectId, featureId }: ToastScope): ResolvedScope | null {
  const feature = featureId == null ? undefined : cachedFeature(featureId);
  const inProject = projectId ?? feature?.project_id;
  const project = inProject == null ? undefined : cachedProject(inProject);
  if (!project) return null;
  return {
    projectId: project.id,
    project: project.name,
    conversation: featureId == null ? undefined : (liveTitle(featureId) ?? feature?.title),
  };
}

/** The auto-named title pushed over the socket, ahead of the fetched one. */
function liveTitle(featureId: number): string | undefined {
  const session = useWsSessionStore.getState().sessions[wsSessionIdFromFeature(featureId)];
  return session?.featureTitle ?? undefined;
}
