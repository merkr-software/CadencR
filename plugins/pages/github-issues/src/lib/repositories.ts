import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { GitHost, pluginPageProjects, type PluginPageProject } from "@cadencr/tab-sdk/api";

import { answered } from "./errors";

/** A GitHub repository, with the Cadencr projects that track it. */
export interface Repository {
  /** Its web address, which is also what names it. */
  url: string;
  /** `owner/name`. */
  name: string;
  projects: { id: number; name: string }[];
}

/** What every request about a repository carries: the service refuses another one. */
export interface Place {
  project_id: number;
  repository: string;
}

export function placeOf(repository: Repository): Place {
  return { project_id: repository.projects[0]?.id ?? 0, repository: repository.url };
}

export function repositoriesOf(projects: PluginPageProject[]): Repository[] {
  const found = new Map<string, Repository>();
  for (const { id, name, repository } of projects) {
    if (repository?.host !== GitHost.GitHub) continue;
    const known = found.get(repository.web_url);
    if (known) known.projects.push({ id, name });
    else
      found.set(repository.web_url, {
        url: repository.web_url,
        name: repository.full_name,
        projects: [{ id, name }],
      });
  }
  return [...found.values()];
}

export function useRepositories(): UseQueryResult<Repository[]> {
  return useQuery({
    queryKey: ["repositories"],
    queryFn: async () => repositoriesOf(await answered(pluginPageProjects())),
  });
}
