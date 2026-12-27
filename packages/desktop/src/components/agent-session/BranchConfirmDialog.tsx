import { memo } from "react";
import { useUiTranslation } from "@/lib/i18n/ui";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useWsSessionStore } from "@/stores/ws-session-store";

interface BranchConfirmDialogProps {
  /** Only render when the pending confirm targets this session. */
  wsSessionId: string;
}

/**
 * Dirty-worktree confirmation for a rewind. The backend replies
 * `branch.needs_confirm` when restoring would discard uncommitted changes;
 * confirming re-runs the rewind with `confirmDiscard`. Mounted per-session and
 * gated on the pending confirm's session id, so exactly one dialog can show.
 * Memoized: its session re-renders on every streamed token, the dialog only
 * when its confirm changes.
 */
export const BranchConfirmDialog = memo(function BranchConfirmDialog({
  wsSessionId,
}: BranchConfirmDialogProps) {
  const { t } = useUiTranslation();
  const branchConfirm = useWsSessionStore((s) =>
    s.branchConfirm?.sessionId === wsSessionId ? s.branchConfirm : null,
  );
  const resolveBranchConfirm = useWsSessionStore((s) => s.resolveBranchConfirm);

  return (
    <ConfirmDialog
      open={branchConfirm != null}
      onOpenChange={(next) => !next && resolveBranchConfirm(false)}
      title={t(
        "conversation.stream.branchConfirmDialog.discardChangesAndRewind",
        "Discard changes and rewind?",
      )}
      description={
        branchConfirm?.reason
          ? t(
              "conversation.stream.branchConfirmDialog.cannotUndo",
              "{{reason}} This cannot be undone.",
              { reason: branchConfirm.reason },
            )
          : t(
              "conversation.stream.branchConfirmDialog.discardWarning",
              "Rewinding will discard uncommitted changes in the worktree. This cannot be undone.",
            )
      }
      confirmText={t("conversation.stream.branchConfirmDialog.discardRewind", "Discard & rewind")}
      variant="destructive"
      // It opens once the service has checked the worktree: the user may be back
      // in the composer, sending with this very chord.
      submitShortcut={false}
      onConfirm={() => resolveBranchConfirm(true)}
    />
  );
});
