import { useMemo, useState } from "react";
import { useGetFeatureSettings, useGetProjectSettings } from "@/api/generated";
import { settingsArrayToMap } from "@/api/settings";
import { useLaunchSource } from "@/hooks/useLaunchSource";
import { useProjectGit } from "@/hooks/useProjectGit";
import { useWorkspaceSessionSelector } from "@/hooks/useWorkspaceSession";
import {
  launchAgentStage,
  launchPlace,
  plannedSetup,
  type LaunchAgentStage,
  type LaunchPlace,
} from "@/lib/launch/launch-plan";
import type { SessionEntry } from "@/stores/ws-session-types";

export interface ConversationLaunch {
  place: LaunchPlace;
  /** The branch left behind, or the one the project folder is on. */
  trunk: string | null;
}

/** Where the conversation's first turn runs, and how far getting it there is. */
export function useConversationLaunch({
  sessionId,
  featureId,
  projectId,
  live,
}: {
  sessionId: string;
  featureId: number;
  projectId: number | null;
  live: boolean;
}): ConversationLaunch {
  const source = useLaunchSource(sessionId);
  const { data } = useGetFeatureSettings(featureId);
  const settings = useMemo(() => settingsArrayToMap(data), [data]);
  const { data: projectSettings } = useGetProjectSettings(projectId ?? 0, {
    query: { staleTime: Infinity, enabled: live && projectId !== null },
  });
  // Reusing a branch may find its worktree already set up: nothing to foresee.
  const setupScript =
    live && settings.worktree_mode !== "reuse"
      ? settingsArrayToMap(projectSettings).setup_worktree
      : undefined;
  const planned = useMemo(() => plannedSetup(setupScript), [setupScript]);
  const place = useMemo(() => launchPlace(source, settings, planned), [planned, settings, source]);
  const folderBranch = useProjectGit(projectId, live).branch ?? null;
  // The folder moves to its new branch once that is made: what it left is the
  // branch it was on until then. Seen later, its branch says nothing of it.
  const [leftBranch, setLeftBranch] = useState(place.ready ? null : folderBranch);
  if (!place.ready && folderBranch !== null && leftBranch !== folderBranch) {
    setLeftBranch(folderBranch);
  }
  const forkedFrom = place.base ?? (leftBranch === place.branch ? null : leftBranch);
  const trunk = place.kind === "project" ? folderBranch : forkedFrom;
  return useMemo(() => ({ place, trunk }), [place, trunk]);
}

const selectAgentStart = (entry: SessionEntry | undefined) => {
  const prompt = entry?.rootBlocks.find((block) => block.type === "user_message");
  return {
    providerId: entry?.currentSelection?.providerId ?? null,
    // Without receipts, a bound runtime is the closest sign it has the prompt.
    promptReceived: prompt?.promptDeliveryState
      ? prompt.promptDeliveryState === "received_agent"
      : (entry?.runtimeConfigReady ?? false),
    // An empty thinking block is no row yet: the model is at work all the same.
    thinking: entry?.rootBlocks.some((block) => block.type === "thinking") ?? false,
  };
};

export interface AgentStart {
  providerId: string | null;
  stage: LaunchAgentStage;
}

/** What the agent is doing before its first row. */
export function useAgentStart(sessionId: string, place: LaunchPlace): AgentStart {
  const { providerId, promptReceived, thinking } = useWorkspaceSessionSelector(
    sessionId,
    selectAgentStart,
  );
  return { providerId, stage: launchAgentStage({ place, promptReceived, thinking }) };
}
