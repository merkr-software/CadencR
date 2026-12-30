import { memo, type ReactElement } from "react";
import { ArchiveFeatureDialog } from "@/components/ArchiveFeatureDialog";
import type { ArchiveFeatureOptions } from "@/hooks/useArchiveFeatureAction";
import type { DeleteFeature } from "@/hooks/useFeatureRowMutations";
import { FeatureDeleteDialog } from "@/components/FeatureDeleteDialog";
import type { useFeatureArchiveConfirmation } from "@/components/useFeatureArchiveConfirmation";

interface FeatureArchiveDialogsProps {
  projectId: number;
  /** The conversation being archived (or deleted, once archived); null when none. */
  confirmFeatureId: number | null;
  confirmation: ReturnType<typeof useFeatureArchiveConfirmation>;
  onClose: () => void;
  onArchive: (featureId: number, options: ArchiveFeatureOptions) => void;
  onDelete: DeleteFeature;
}

/**
 * The archive dialog of an active conversation and the delete confirmation of
 * an archived one, whichever the confirmation settled on. Shared by the
 * project tree and the rows above it, so archiving reads the same everywhere.
 * Memoized: its hosts re-render on every conversation switch, closed dialogs
 * included, while none of its props change.
 */
export const FeatureArchiveDialogs = memo(function FeatureArchiveDialogs({
  projectId,
  confirmFeatureId,
  confirmation,
  onClose,
  onArchive,
  onDelete,
}: FeatureArchiveDialogsProps): ReactElement {
  const onOpenChange = (open: boolean): void => {
    if (!open) onClose();
  };
  return (
    <>
      <ArchiveFeatureDialog
        open={confirmFeatureId != null && confirmation.action === "archive"}
        feature={confirmation.feature}
        projectId={projectId}
        hasLiveWorktree={confirmation.cleanup.hasLiveWorktree}
        hasResidualWorktreeDirectory={confirmation.cleanup.hasResidualWorktreeDirectory}
        showWorktreeRemoval={confirmation.cleanup.showWorktreeRemoval}
        showBranchRemoval={confirmation.cleanup.showBranchRemoval}
        externalWorktree={confirmation.cleanup.externalWorktree}
        worktreeSharedWith={confirmation.cleanup.worktreeSharedWith}
        onOpenChange={onOpenChange}
        onArchive={onArchive}
      />
      <FeatureDeleteDialog
        open={confirmFeatureId != null && confirmation.action === "delete"}
        feature={confirmation.feature}
        onOpenChange={onOpenChange}
        onDelete={onDelete}
      />
    </>
  );
});
