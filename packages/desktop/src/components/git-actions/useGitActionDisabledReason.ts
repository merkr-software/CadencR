import { useMemo } from "react";
import { useUiTranslation } from "@/lib/i18n/ui";
import { selectGitStatus, useGitStatusStore } from "@/stores/useGitStatusStore";
import { deriveGitAction, type GitAction } from "./useGitAction";
import { useGitUpdatePending } from "./useGitUpdatePending";

/**
 * Why a Git action is unavailable for the conversation right now, worded as the
 * header's Git picker words it; `null` when it can run. For a control outside
 * the header (the phone Git tab's Commit bar, the empty Pull request view) that
 * runs the header's action through `runShortcutAction`.
 */
export function useGitActionDisabledReason(featureId: number, action: GitAction): string | null {
  const { t } = useUiTranslation();
  const snapshot = useGitStatusStore(selectGitStatus(featureId));
  const statusError = useGitStatusStore((state) => state.healthByFeature[featureId]?.statusError);
  const updatePending = useGitUpdatePending(featureId);
  return useMemo(
    () => deriveGitAction(snapshot, { updatePending, statusError }, t).disabled[action],
    [action, snapshot, statusError, t, updatePending],
  );
}
