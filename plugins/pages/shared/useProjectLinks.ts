import { useCallback, useMemo } from "react";
import type { PluginPageProject } from "@cadencr/tab-sdk/api";
import { useStorage } from "@cadencr/tab-sdk/react";

import { readProjects } from "./projects";
import type { TicketGroup } from "./ticket";
import { useLoaded } from "./useLoaded";

export interface ProjectLinks {
  projects: PluginPageProject[] | null;
  error: string | null;
  reload: () => void;
  /** Reads the projects again behind the ones on screen. */
  refresh: () => void;
  /** The Cadencr project tickets of `group` go to, `null` until the user picked one. */
  projectFor: (group: TicketGroup | undefined, groupId: string) => number | null;
  link: (groupId: string, projectId: number) => Promise<void>;
}

const NO_LINKS: Record<string, number> = {};

/** Which Cadencr project each group of the tool is worked on in. Remembered on this computer. */
export function useProjectLinks(): ProjectLinks {
  const { value, loading, error, reload, refresh } = useLoaded(readProjects);
  const stored = useStorage<Record<string, number>>("project-links", NO_LINKS);
  const { set, value: links } = stored;
  const link = useCallback(
    (groupId: string, projectId: number) => set({ ...links, [groupId]: projectId }),
    [links, set],
  );
  const projectFor = useCallback(
    (group: TicketGroup | undefined, groupId: string) => {
      const linked = links[groupId] ?? group?.projectId;
      // A project removed from Cadencr since is no answer.
      return value?.some((project) => project.id === linked) ? (linked ?? null) : null;
    },
    [links, value],
  );
  const message = error?.message ?? stored.error?.message ?? null;
  return useMemo(
    () => ({
      projects: loading || stored.loading ? null : value,
      error: message,
      reload,
      refresh,
      projectFor,
      link,
    }),
    [link, loading, message, projectFor, refresh, reload, stored.loading, value],
  );
}
