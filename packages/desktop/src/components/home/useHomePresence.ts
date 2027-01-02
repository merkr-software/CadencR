import { useListFeatureSubagents, type SubagentRun } from "@/api/generated";
import { useConversationObjects } from "@/hooks/useConversationObjects";
import { holdsPort, useFeaturePorts } from "@/hooks/useFeaturePorts";
import { homePace, useFeatureResourceCount } from "@/hooks/useFeatureResources";
import { useScheduleList } from "@/hooks/useSchedules";
import { useWorkspaceSessionSelector } from "@/hooks/useWorkspaceSession";
import type { HomeSectionId } from "@/lib/home/home-sections";
import { canPropose } from "@/lib/home/pr-steps";
import { useHasIndicators } from "@/lib/plugin-tabs/indicators";
import { snapshotError, threadPrs } from "@/lib/thread-prs";
import { selectGitDisplayStatus, useGitStatusStore } from "@/stores/useGitStatusStore";
import { selectPrStatus, usePrStatusStore } from "@/stores/usePrStatusStore";
import type { SessionEntry } from "@/stores/ws-session-types";
import type { HomeConversation } from "./home-conversation";

/** Whether a section has something to say; undefined until that is known. */
export type HomePresence = Record<HomeSectionId, boolean | undefined>;

function taskSlice(entry: SessionEntry | undefined): { tasks: boolean | undefined } {
  if (entry && entry.todos.length > 0) return { tasks: true };
  // A history that could not be read is settled too, and says nothing of its tasks.
  const isRead = entry?.persistedLoaded && !entry.historyLoadFailure;
  return { tasks: isRead ? false : undefined };
}

const countRuns = (runs: SubagentRun[]): number => runs.length;

/**
 * Whether a list that was asked for has rows. One that could not be read shows
 * its section, where the error is said, and keeps it while it is read again:
 * that clears the error, and a section that left with it would come back with
 * the next one, and read again each time.
 */
function hasRows(count: number | undefined, isFetched: boolean): boolean | undefined {
  return count === undefined ? isFetched || undefined : count > 0;
}

/**
 * Which sections have something to show. The rest are named in one line at the
 * end of the tab, so an empty conversation is not a wall of empty cards. A
 * hidden section asks for nothing.
 */
export function useHomePresence(
  conversation: HomeConversation,
  shown: ReadonlySet<HomeSectionId>,
): HomePresence {
  const { featureId, sessionKey, state, active, hasGit } = conversation;
  const git = useGitPresence(featureId, hasGit);
  const { tasks } = useWorkspaceSessionSelector(sessionKey, taskSlice);
  const agents = useListFeatureSubagents(featureId, {
    query: { enabled: active && shown.has("agents"), select: countRuns },
  });
  const objects = useConversationObjects(featureId, state, active && shown.has("objects"));
  const ports = useFeaturePorts(false, active && shown.has("ports"));
  const resources = useFeatureResourceCount(featureId, {
    enabled: active && shown.has("resources"),
    pace: homePace(state),
  });
  const plugins = useHasIndicators(featureId, shown.has("plugins"));
  const schedules = useScheduleList({ feature_id: featureId }, active && shown.has("schedules"));
  return {
    status: true,
    ...git,
    tasks,
    agents: hasRows(agents.data, agents.isFetched),
    objects: hasRows(objects.data?.objects.length, objects.isFetched),
    resources: hasRows(resources.data, resources.isFetched),
    ports: holdsPort(ports, featureId),
    plugins,
    schedules: hasRows(
      schedules.isRead
        ? schedules.schedules.filter(({ completed }) => !completed).length
        : undefined,
      schedules.isFetched,
    ),
    messages: true,
  };
}

function useGitPresence(
  featureId: number,
  hasGit: boolean | undefined,
): Pick<HomePresence, "changes" | "branches" | "pull-requests"> {
  const snapshot = useGitStatusStore(selectGitDisplayStatus(featureId));
  const prs = usePrStatusStore(selectPrStatus(featureId));
  if (hasGit === false) return { changes: false, branches: false, "pull-requests": false };
  if (!snapshot) return { changes: undefined, branches: undefined, "pull-requests": undefined };
  return {
    // No branch: the folder or its repository is gone, and a status of zeros would read as all committed.
    changes: snapshot.current_branch !== "",
    branches: true,
    "pull-requests":
      threadPrs(prs).length > 0 || snapshotError(prs) !== null || canPropose(snapshot, prs),
  };
}
