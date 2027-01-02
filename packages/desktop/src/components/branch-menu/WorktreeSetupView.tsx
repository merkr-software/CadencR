import type { ReactElement } from "react";
import { LaunchGraph } from "@/components/agent-session/launch/LaunchGraph";
import { LaunchOutput } from "@/components/agent-session/launch/LaunchOutput";
import type { WorktreeSetupState } from "@/hooks/useWorktreeSetup";
import { WorktreeWarnings } from "./WorktreeWarnings";

/** How the worktree was made: its steps, the setup's whole output, a retry when it failed. */
export function WorktreeSetupView({
  featureId,
  worktree,
}: {
  featureId: number;
  worktree: WorktreeSetupState;
}): ReactElement {
  const { place, sessionId, onRetrySetup } = worktree;
  return (
    <div className="min-h-0 space-y-2 overflow-y-auto px-3 py-2.5 phone:px-4">
      <WorktreeWarnings worktree={worktree} />
      <LaunchGraph place={place} trunk={place.base} onRetrySetup={onRetrySetup} />
      <LaunchOutput sessionId={sessionId} featureId={featureId} />
    </div>
  );
}
