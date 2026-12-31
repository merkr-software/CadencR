import { createElement, type ReactNode } from "react";
import {
  notifyManager,
  QueryClientProvider,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import {
  getGetFeatureQueryKey,
  getGetUsageStatsQueryKey,
  getGetWorkspaceSettingQueryKey,
  getListFeatureDraftsQueryKey,
  getListProjectsQueryKey,
  getListSchedulesQueryKey,
  getListThemesQueryKey,
  getListVirtualSkillsQueryKey,
  getPluginBundleListQueryKey,
  getPluginIndicatorsQueryKey,
  type PluginIndicatorList,
  type SettingValueResponse,
  type UsageStatsResponse,
} from "@/api/generated";
import { getWorkspaceSettingsQueryKey } from "@/api/settings";
import { createTestQueryClient, render, renderHook } from "@/test-utils";

type Fixture = (client: QueryClient) => void;

// Only seed the background queries a suite declares. Keep the real observers,
// writes and invalidations, and never replace a value supplied by a test.
export function renderWithQueries(...fixtures: Fixture[]): typeof render {
  return (ui, { queryClient = createTestQueryClient(), ...options } = {}) => {
    for (const seed of fixtures) seed(queryClient);
    return render(ui, { ...options, queryClient });
  };
}

export function renderHookWithQueries<T>(
  hook: () => T,
  { queryClient = createTestQueryClient() }: { queryClient?: QueryClient } = {},
) {
  return renderHook(hook, {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children),
  });
}

export function seedQuery<T>(client: QueryClient, key: QueryKey, data: T) {
  if (client.getQueryState(key)) return;
  // Fixture data must survive temporary unmounts, even on a test client
  // whose default gcTime is zero. Invalidation still triggers a real read.
  client.setQueryDefaults(key, { staleTime: Infinity, gcTime: Infinity });
  client.setQueryData(key, data);
}

// Let observers join a real in-flight query. Resolve it from act() after
// asserting the loading state so no request can outlive the test.
export function startPendingQuery<T>(client: QueryClient, queryKey: QueryKey) {
  const { promise, resolve } = Promise.withResolvers<T>();
  // Seeded data counts as fresh, and would be the answer instead of a read.
  const pending = client.fetchQuery({ queryKey, queryFn: () => promise, staleTime: 0 });
  return async (data: T) => {
    resolve(data);
    await pending;
    // Flush observer notifications before callers assert the final UI.
    await new Promise<void>((done) => notifyManager.schedule(done));
  };
}

export function seedWorkspaceSetting(key: string, value: string | null): Fixture {
  return (client) => {
    seedQuery<SettingValueResponse>(client, getGetWorkspaceSettingQueryKey(key), { value });
  };
}

export function unsetSettings(...keys: string[]): Fixture {
  return (client) => {
    for (const key of keys) {
      seedWorkspaceSetting(key, null)(client);
    }
  };
}

export function emptyWorkspaceSettings(client: QueryClient) {
  seedQuery(client, getWorkspaceSettingsQueryKey(), []);
}

export function noVirtualSkills(client: QueryClient) {
  seedQuery(client, getListVirtualSkillsQueryKey(), []);
}

export function noSessionSchedules(client: QueryClient) {
  seedQuery(client, getListProjectsQueryKey(), []);
  // Mirror useSchedules: an empty object also matches filtered keys when
  // TanStack applies query defaults. Both filters must be absent.
  seedQuery(client, getListSchedulesQueryKey({ feature_id: undefined, project_id: undefined }), []);
}

/** The sidebar's first section, hidden without a draft. */
export function noDrafts(client: QueryClient) {
  seedQuery(client, getListFeatureDraftsQueryKey(), []);
}

/** A conversation whose first prompt was sent, as its screen reads it. */
export function startedFeature(id: number): Fixture {
  return (client) => {
    seedQuery(client, getGetFeatureQueryKey(id), { id, project_id: 2, status: "active" });
  };
}

/** Every sidebar row reads the plugin indicators. */
export function noPluginIndicators(client: QueryClient) {
  seedQuery<PluginIndicatorList>(client, getPluginIndicatorsQueryKey(), {
    plugins: [],
    shown: [],
  });
}

/** Settings → Plugins lists what is built on this computer: here, neither a bundle nor a theme. */
export function noLocalPlugins(client: QueryClient) {
  seedQuery(client, getPluginBundleListQueryKey(), []);
  seedQuery(client, getListThemesQueryKey(), []);
}

export function noUsageStats(client: QueryClient) {
  const days = 30;
  seedQuery<UsageStatsResponse>(client, getGetUsageStatsQueryKey({ days }), {
    days,
    end_day: "2026-01-31",
    entries: [],
  });
}
