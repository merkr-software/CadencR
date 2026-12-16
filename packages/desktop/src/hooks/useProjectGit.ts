import { createContext, useContext, useEffect, useMemo, useRef } from "react";
import { useGetBranch } from "@/api/generated";

/** Shared by the workspace and every place that offers a working copy.
 * A missing branch alone is ambiguous: an unborn repository still has Git. */
export function useProjectGit(projectId: number | null | undefined, enabled = true) {
  const validProject = projectId != null && projectId > 0;
  const { data, error, refetch } = useGetBranch(
    { project_id: projectId ?? 0 },
    {
      query: {
        enabled: enabled && validProject,
        subscribed: validProject,
        // A terminal or an external editor can initialize the folder.
        refetchOnWindowFocus: true,
        refetchOnReconnect: true,
      },
    },
  );
  return useMemo(
    () => ({
      hasGit: error ? undefined : data?.has_git,
      branch: error ? undefined : (data?.branch ?? undefined),
      error,
      retry: () => void refetch({ cancelRefetch: false }),
    }),
    [data, error, refetch],
  );
}

export type ProjectGit = ReturnType<typeof useProjectGit>;

// A single decision per workspace, including its portals and editor tabs.
// Standalone Git tools outside a workspace still resolve their own checkout.
export const WorkspaceGitContext = createContext<ProjectGit | null>(null);

export function useWorkspaceHasGit(): boolean {
  const git = useContext(WorkspaceGitContext);
  return git == null || git.hasGit === true;
}

/** Recheck the folder on entry, including a repository removed outside the app. */
export function useRefreshOnGitFocus(git: ProjectGit, focused: boolean): void {
  const wasFocused = useRef(focused);
  useEffect(() => {
    const opened = focused && !wasFocused.current;
    wasFocused.current = focused;
    if (opened && git.hasGit !== undefined) git.retry();
  }, [focused, git]);
}
