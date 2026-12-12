import { toast } from "sonner";
import { z } from "zod";
import { scopedToastDescription } from "@/components/ToastScope";
import { WORKTREE_UNAVAILABLE, worktreeUnavailableMessage } from "@/lib/api-errors";
import { localizedToastText } from "@/lib/i18n/toast-text";
import { translateUi } from "@/lib/i18n/ui";
import type { GitStatusHealth } from "./useGitStatusStore";

export const statusHealthSchema = z.object({
  feature_id: z.number(),
  error: z.string().min(1).optional(),
  code: z.string().optional(),
  watcher_error: z.string().min(1).nullable().optional(),
});

const issues = [
  { field: "statusError", prefix: "git-status-error" },
  { field: "watcherError", prefix: "git-watcher-error" },
] as const;

export function notifyGitStatusHealth(
  featureId: number,
  previous: GitStatusHealth | undefined,
  next: GitStatusHealth | undefined,
): void {
  for (const { field, prefix } of issues) {
    const error = next?.[field];
    if (error === previous?.[field]) continue;
    const id = `${prefix}-${featureId}`;
    if (error) {
      const unavailable = field === "statusError" && next?.statusErrorCode === WORKTREE_UNAVAILABLE;
      const label = unavailable
        ? translateUi("workspace.git.status.worktreeUnavailable", "Worktree unavailable")
        : field === "watcherError"
          ? translateUi(
              "workspace.git.status.liveUpdatesUnavailable",
              "Git live updates unavailable",
            )
          : translateUi("workspace.git.wsGitStatusHandler.gitStatusError", "Git status error");
      const detail = unavailable ? localizedToastText(worktreeUnavailableMessage) : error;
      toast.error(label, { id, description: scopedToastDescription({ featureId }, detail) });
    } else {
      toast.dismiss(id);
    }
  }
}
