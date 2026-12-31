import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  getGetProjectSettingsQueryOptions,
  getListProjectsQueryOptions,
  useGetFeature,
  type Feature,
} from "@/api/generated";
import { navigateToConversation } from "@/lib/conversation-route";

const projectOf = (feature: Feature): number => feature.project_id;

/** What the new project's screen starts from, so it does not show the wrong folder or worktree mode first. */
async function loadProject(client: QueryClient, projectId: number): Promise<void> {
  const settings = client.ensureQueryData(getGetProjectSettingsQueryOptions(projectId));
  const known = await client.ensureQueryData(getListProjectsQueryOptions());
  if (!known.some((project) => project.id === projectId)) {
    // Added from another device.
    await client.fetchQuery(getListProjectsQueryOptions());
  }
  await settings;
}

/**
 * Keep the address of the conversation on screen true to its record: its
 * project changes until its first prompt, here or on another device. The same
 * session stays mounted, in the other project's folder.
 */
export function useFollowProject(projectId: number, featureId: number): void {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: recorded } = useGetFeature(featureId, { query: { select: projectOf } });
  useEffect(() => {
    if (recorded === undefined || recorded === projectId) return undefined;
    let isCurrent = true;
    const follow = (): void => {
      if (!isCurrent) return;
      navigateToConversation(navigate, recorded, featureId, { featureKnown: true, replace: true });
    };
    // Followed even when it could not be loaded ahead: the change is done, and
    // the screen reads the same again, with its own errors.
    loadProject(queryClient, recorded).then(follow, follow);
    return () => {
      isCurrent = false;
    };
  }, [featureId, navigate, projectId, queryClient, recorded]);
}
