import { memo } from "react";
import { useGitStatusSubscription } from "@/hooks/useGitStatusSubscription";
import { useInitialGitStatus } from "@/hooks/useInitialGitStatus";

interface FeatureGitStatusSyncProps {
  featureId: number;
  enabled: boolean;
}

/**
 * Feeds a conversation's Git status store, as a childless leaf.
 *
 * Its hooks follow whether the workspace is on screen and what the live
 * subscription answered, so they render several times per conversation switch.
 * Called from the workspace root, they re-rendered both whole workspaces at
 * each switch. Keep it that way: it must never take children.
 */
export const FeatureGitStatusSync = memo(function FeatureGitStatusSync({
  featureId,
  enabled,
}: FeatureGitStatusSyncProps): null {
  useGitStatusSubscription(enabled ? featureId : null);
  useInitialGitStatus(featureId, enabled);
  return null;
});
