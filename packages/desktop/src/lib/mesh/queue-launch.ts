import type { QueryClient } from "@tanstack/react-query";
import {
  enqueueLaunch,
  getListLaunchesQueryKey,
  type EnqueueLaunchRequest,
  type PeerBranch,
  type QueuedLaunch,
} from "@/api/generated";
import type { ResolvedWorktreeChoice } from "@/lib/worktree-mode";
import { clearLaunch } from "@/stores/launch-machine-store";
import { dropLocalPlaceholder, type FirstPromptPayload } from "./launch-on-machine";
import { forgetLaunchKey, isAmbiguousFailure, launchKeyFor } from "./launch-keys";

/** The composer's worktree choice, as the machine that gets the launch applies it. */
export function queuedBranch(choice: ResolvedWorktreeChoice): PeerBranch {
  switch (choice.backendMode) {
    case "skip":
      return choice.checkout ? { mode: "on_branch", branch: choice.checkout } : { mode: "none" };
    case "project_branch":
      return { mode: "project_branch", base: choice.base };
    case "reuse":
      return { mode: "pushed_branch", branch: choice.reuseBranch };
    case "new":
      return { mode: "new_worktree", base: choice.baseBranch };
  }
}

/** The first prompt and its settings, held by this machine for `nodeId`. */
export function enqueueRequest(
  nodeId: string,
  projectId: number,
  payload: FirstPromptPayload,
  launchKey: string,
): EnqueueLaunchRequest {
  return {
    uuid: launchKey,
    target_node_id: nodeId,
    project_id: projectId,
    prompt: payload.text,
    attachments: payload.attachments ?? [],
    branch: queuedBranch(payload.choice),
    provider: payload.selection?.providerId ?? null,
    model: payload.selection?.modelId ?? null,
    thinking_level: payload.settings.thinkingEffort ?? null,
    permission_mode: payload.settings.permissionMode,
    access_mode: payload.settings.accessMode,
  };
}

export interface QueueContext {
  /** This machine's (or the serving machine's) new, empty conversation. */
  featureId: number;
  projectId: number;
  queryClient: QueryClient;
}

/**
 * Hand the first prompt to the launch queue of the machine this client talks
 * to: it starts the conversation on `nodeId` once that machine is back. The
 * empty conversation here goes; the sidebar shows the waiting launch under
 * its project. Rejects (the composer keeps the draft) when the queue refuses.
 */
export async function queueOnMachine(
  nodeId: string,
  payload: FirstPromptPayload,
  context: QueueContext,
): Promise<QueuedLaunch> {
  const destination = { via: "queue", nodeId } as const;
  const request = enqueueRequest(
    nodeId,
    context.projectId,
    payload,
    launchKeyFor(context.featureId, destination),
  );
  const queued = await enqueueOnce(request);
  clearLaunch(context.featureId);
  forgetLaunchKey(context.featureId, destination);
  void context.queryClient.invalidateQueries({ queryKey: getListLaunchesQueryKey() });
  await dropLocalPlaceholder(context);
  return queued;
}

/**
 * Queue the launch under its uuid. When the answer is lost, the same request
 * goes once more: the queue answers the launch the first one queued, if any,
 * instead of queuing it twice.
 */
async function enqueueOnce(request: EnqueueLaunchRequest): Promise<QueuedLaunch> {
  try {
    return await enqueueLaunch(request);
  } catch (error) {
    if (!isAmbiguousFailure(error)) throw error;
    return enqueueLaunch(request);
  }
}
