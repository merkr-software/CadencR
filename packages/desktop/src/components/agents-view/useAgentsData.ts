import { useEffect, useMemo, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import {
  FeatureStatus,
  getGetFeatureQueryOptions,
  useListActiveFeatures,
  useListProjects,
  type Feature,
  type PrAutopilot,
  type PrStatusSnapshot,
  type Project,
} from "@/api/generated";
import { useAttentionStates } from "@/hooks/useAttentionIndex";
import type { AgentFacts, PrStatus } from "@/lib/agents-view/agents-filter";
import { missionsOf } from "@/lib/agents-view/missions";
import type { StateOf } from "@/lib/agents-view/screen-members";
import { useUiTranslation } from "@/lib/i18n/ui";
import { prActionKind } from "@/lib/next-actions";
import { isOpenPr, threadPrs } from "@/lib/thread-prs";
import { usePrAutopilotStore } from "@/stores/pr-autopilot-store";
import { useSessionStatusStore } from "@/stores/session-status-store";
import { usePrStatusStore } from "@/stores/usePrStatusStore";

const NO_IDS: readonly number[] = [];
const NO_FEATURES: Feature[] = [];
const NO_PROJECTS: Project[] = [];

export interface AgentsData {
  /** Every active conversation whose project is known, last activity first. */
  ids: readonly number[];
  features: ReadonlyMap<number, Feature>;
  projects: ReadonlyMap<number, Project>;
  projectList: readonly Project[];
  facts: readonly AgentFacts[];
  /** The same, to look one up. */
  agents: ReadonlyMap<number, AgentFacts>;
  stateOf: StateOf;
  /** The list and the live statuses have come in: who is on screen can be decided. */
  isReady: boolean;
  isPending: boolean;
  error: unknown;
  retry: () => void;
  /** Read the lists again; rejects when one can't be. */
  refresh: () => Promise<void>;
}

/**
 * The agents page's conversations, from the lists the sidebar already keeps
 * current. Transcripts are not part of it: each pane on screen loads its own.
 * `createdIds`: created on the page, in no list until their first prompt.
 */
export function useAgentsData(createdIds: readonly number[] = NO_IDS): AgentsData {
  const featuresQuery = useListActiveFeatures();
  const projectsQuery = useListProjects();
  const projectList = projectsQuery.data ?? NO_PROJECTS;
  const listed = featuresQuery.data ?? NO_FEATURES;
  const notStarted = useNotStarted(createdIds);
  const allFeatures = useMemo(
    () => (notStarted.length === 0 ? listed : [...notStarted, ...listed]),
    [listed, notStarted],
  );
  const projects = useMemo(
    () => new Map(projectList.map((project) => [project.id, project])),
    [projectList],
  );
  const features = useMemo(
    () =>
      new Map(
        allFeatures
          .filter((feature) => projects.has(feature.project_id))
          .map((feature) => [feature.id, feature]),
      ),
    [allFeatures, projects],
  );
  const ids = useMemo(() => [...features.keys()], [features]);
  const stateOf = useStateOf();
  const facts = useAgentFacts(features, projects, stateOf);
  const agents = useMemo(() => new Map(facts.map((agent) => [agent.id, agent])), [facts]);
  const hasLiveStatus = useSessionStatusStore((state) => state.hasSnapshot);

  const isPending = featuresQuery.isPending || projectsQuery.isPending;
  // A failed refresh keeps the list it had.
  const error =
    (featuresQuery.data ? null : featuresQuery.error) ??
    (projectsQuery.data ? null : projectsQuery.error);
  const isReady = useOnceTrue(!isPending && !error && hasLiveStatus);
  const { refetch: refetchFeatures } = featuresQuery;
  const { refetch: refetchProjects } = projectsQuery;
  useMissingProjects(projectsQuery.data ? allFeatures : NO_FEATURES, projects, refetchProjects);
  const { retry, refresh } = useMemo(
    () => ({
      retry: (): void => {
        void refetchFeatures();
        void refetchProjects();
      },
      refresh: async (): Promise<void> => {
        const options = { throwOnError: true };
        await Promise.all([refetchFeatures(options), refetchProjects(options)]);
      },
    }),
    [refetchFeatures, refetchProjects],
  );
  return useMemo(
    () => ({
      ids,
      features,
      projects,
      projectList,
      facts,
      agents,
      stateOf,
      isReady,
      isPending,
      error,
      retry,
      refresh,
    }),
    [
      agents,
      error,
      facts,
      features,
      ids,
      isPending,
      isReady,
      projectList,
      projects,
      refresh,
      retry,
      stateOf,
    ],
  );
}

/** Kept until the list has it: once its first prompt is sent, the last one read here says so late. */
function useNotStarted(ids: readonly number[]): readonly Feature[] {
  const { t } = useUiTranslation();
  const features = useQueries({
    queries: ids.map((id) => getGetFeatureQueryOptions(id)),
    combine: (results) => results.flatMap(({ data, isError }) => (data && !isError ? [data] : [])),
  });
  return useMemo(
    () =>
      features.map((feature) =>
        feature.status === FeatureStatus.provisional && !feature.title
          ? { ...feature, title: t("palette.steps.newConversation", "New conversation") }
          : feature,
      ),
    [features, t],
  );
}

/**
 * A project added from another device isn't announced: read the list again when
 * a conversation belongs to one that isn't in it, once for each such project.
 */
function useMissingProjects(
  features: readonly Feature[],
  projects: ReadonlyMap<number, Project>,
  refetch: () => Promise<unknown>,
): void {
  const missing = useMemo(() => {
    const ids = features.map((feature) => feature.project_id).filter((id) => !projects.has(id));
    return [...new Set(ids)].sort((a, b) => a - b).join();
  }, [features, projects]);
  useEffect(() => {
    if (missing) void refetch();
  }, [missing, refetch]);
}

/**
 * A reconnection waits for a new snapshot, with the last statuses still there:
 * the page keeps its panes meanwhile, and what they hold.
 */
function useOnceTrue(value: boolean): boolean {
  const [isLatched, setIsLatched] = useState(value);
  if (value && !isLatched) setIsLatched(true);
  return isLatched || value;
}

function useStateOf(): StateOf {
  const states = useAttentionStates();
  return useMemo(() => (id) => states.get(id) ?? "idle", [states]);
}

function useAgentFacts(
  features: ReadonlyMap<number, Feature>,
  projects: ReadonlyMap<number, Project>,
  stateOf: StateOf,
): readonly AgentFacts[] {
  const pullRequests = usePrStatusStore((state) => state.byFeature);
  const autopilots = usePrAutopilotStore((state) => state.byFeature);
  const missions = useMemo(() => missionsOf(features), [features]);
  return useMemo(
    () =>
      [...features.values()].map((feature) => ({
        id: feature.id,
        title: feature.title,
        label: feature.label?.trim() || null,
        projectId: feature.project_id,
        projectName: projects.get(feature.project_id)?.name ?? "",
        missionId: missions.get(feature.id)?.id ?? feature.id,
        missionName: missions.get(feature.id)?.name ?? null,
        provider: feature.runtime_provider ?? null,
        state: stateOf(feature.id),
        pr: prStatusOf(pullRequests[feature.id], autopilots[feature.id]),
        origin: feature.spawned_by_feature_id == null ? "me" : "agent",
      })),
    [autopilots, features, missions, projects, pullRequests, stateOf],
  );
}

/** Failing and ready are the verdicts of the sidebar's "For me" actions. */
function prStatusOf(
  snapshot: PrStatusSnapshot | undefined,
  autopilot: PrAutopilot | undefined,
): PrStatus {
  const action = prActionKind(snapshot, autopilot);
  if (action === "fix_ci" || action === "take_over") return "failing";
  if (action === "merge") return "ready";
  return threadPrs(snapshot).some((entry) => isOpenPr(entry.pr)) ? "open" : "none";
}
