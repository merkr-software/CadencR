import { useUiTranslation } from "@/lib/i18n/ui";
import { useRef, type KeyboardEvent, type ReactElement } from "react";
import type { Feature } from "@/api/generated";
import { Button } from "@/components/ui/button";
import { DialogSubmitHint } from "@/components/KbdShortcut";
import { KillTerminalsOption } from "@/components/KillTerminalsOption";
import { useDialogSubmitShortcut } from "@/components/git-actions/useDialogSubmitShortcut";
import { useKillTerminalsState } from "@/components/use-kill-terminals-state";
import { useCloseFeatureActivity } from "@/hooks/useCloseFeatureActivity";
import type { DeleteFeature } from "@/hooks/useFeatureRowMutations";
import { deleteFeatureDialogTitle } from "@/lib/feature-archive-decision";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface FeatureDeleteDialogProps {
  open: boolean;
  feature: Feature | undefined;
  /**
   * The button focused on open, which a bare Enter activates: the `delete-feature`
   * shortcut starts on "delete", the sidebar on the safe default.
   */
  initialFocus?: "cancel" | "delete";
  onOpenChange: (open: boolean) => void;
  onDelete: DeleteFeature;
}

/**
 * Confirms the deletion of a conversation. The delete request leaves its
 * terminals and browser tabs running, with no row left to reach them from, so
 * the dialog offers to close them. They close once it is deleted: a failed
 * delete keeps them, and its terminal tab no longer reopens a shell.
 */
export function FeatureDeleteDialog({
  open,
  feature,
  initialFocus = "cancel",
  onOpenChange,
  onDelete,
}: FeatureDeleteDialogProps): ReactElement {
  const { t } = useUiTranslation();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const closeActivity = useCloseFeatureActivity();
  const killState = useKillTerminalsState(open, feature);

  const confirm = (): void => {
    if (!feature) return;
    const activity = {
      projectId: feature.project_id,
      featureId: feature.id,
      shellCount: killState.liveTerminalCount,
      browserCount: killState.liveBrowserCount,
      downloadCount: 0,
    };
    onDelete(feature.id, killState.killTerminals ? () => closeActivity(activity) : undefined);
    onOpenChange(false);
  };
  useDialogSubmitShortcut({ open, onSubmit: confirm });

  const handleKeyDown = (event: KeyboardEvent): void => {
    if (event.key.toLowerCase() !== "t") return;
    event.preventDefault();
    killState.toggleKillTerminals();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="sm:max-w-sm"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (initialFocus === "delete" ? deleteRef : cancelRef).current?.focus();
        }}
        onKeyDown={handleKeyDown}
      >
        <DialogHeader>
          <DialogTitle>{deleteFeatureDialogTitle(feature, t)}</DialogTitle>
          <DialogDescription>
            {t("conversation.featureDeleteDialog.thisCannotBeUndone", "This cannot be undone.")}
          </DialogDescription>
        </DialogHeader>

        {killState.liveTerminalCount + killState.liveBrowserCount > 0 && (
          <KillTerminalsOption
            count={killState.liveTerminalCount}
            browserCount={killState.liveBrowserCount}
            checked={killState.killTerminals}
            onToggle={killState.toggleKillTerminals}
          />
        )}

        <DialogFooter>
          <Button ref={cancelRef} variant="outline" onClick={() => onOpenChange(false)}>
            {t("conversation.featureDeleteDialog.cancel", "Cancel")}
          </Button>
          <Button ref={deleteRef} variant="destructive" onClick={confirm}>
            {t("conversation.featureDeleteDialog.delete", "Delete")}
            <DialogSubmitHint />
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
