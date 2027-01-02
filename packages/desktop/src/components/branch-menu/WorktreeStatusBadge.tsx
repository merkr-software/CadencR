import type { ReactElement } from "react";
import { AlertCircleIcon, AlertTriangleIcon, CheckCircle2Icon, Loader2Icon } from "lucide-react";
import { setupProgress } from "@/components/agent-session/launch/launch-labels";
import { Badge } from "@/components/ui/badge";
import type { WorktreeSetupDisplayStatus, WorktreeSetupState } from "@/hooks/useWorktreeSetup";
import { type UiTranslator, useUiTranslation } from "@/lib/i18n/ui";
import type { LaunchSetup } from "@/lib/launch/launch-plan";
import { cn } from "@/lib/utils";

/** A worktree's state in two words; what went wrong is its tooltip. */
export function WorktreeStatusBadge({
  status,
  place,
}: Pick<WorktreeSetupState, "status" | "place">): ReactElement {
  const { t } = useUiTranslation();
  const badge = badgeContent(status, place.setup, t);
  const error = status === "setup-error" ? place.setup?.error : place.error;
  return (
    <Badge
      variant="secondary"
      data-worktree-status={status}
      title={error || undefined}
      className={cn("shrink-0 gap-1 px-1.5 py-0 text-[10px]", badge.style)}
    >
      {badge.content}
    </Badge>
  );
}

function badgeContent(
  status: WorktreeSetupDisplayStatus,
  setup: LaunchSetup | null | undefined,
  t: UiTranslator,
): {
  content: ReactElement;
  style: string;
} {
  if (status === "removed") {
    return {
      content: (
        <>
          <AlertTriangleIcon className="size-2.5" />{" "}
          {t("conversation.worktreeSetupHeader.removed", "removed")}
        </>
      ),
      style: "bg-destructive/15 text-destructive",
    };
  }
  if (status === "health-error") {
    return {
      content: (
        <>
          <AlertCircleIcon className="size-2.5" />{" "}
          {t("conversation.worktreeSetupHeader.checkFailed", "check failed")}
        </>
      ),
      style: "bg-destructive/15 text-destructive",
    };
  }
  if (status === "checking") {
    return {
      content: (
        <>
          <Loader2Icon className="size-2.5 animate-spin" />{" "}
          {t("conversation.worktreeSetupHeader.checking", "checking")}
        </>
      ),
      style: "bg-muted text-muted-foreground",
    };
  }
  if (status === "ready") {
    return {
      content: (
        <>
          <CheckCircle2Icon className="size-2.5" />{" "}
          {t("conversation.worktreeSetupHeader.ready", "ready")}
        </>
      ),
      style: "bg-[var(--acc-green)]/15 text-[var(--acc-green)]",
    };
  }
  if (status === "creating" || status === "setting-up") {
    const progress = setup ? setupProgress(setup, t) : null;
    return {
      content: (
        <>
          <Loader2Icon className="size-2.5 animate-spin" />{" "}
          {status === "creating"
            ? t("conversation.worktreeSetupHeader.creating", "creating")
            : t("conversation.worktreeSetupHeader.settingUp", "setting up")}
          {progress && <span className="tabular-nums">{progress}</span>}
        </>
      ),
      style: "bg-[var(--acc-cyan)]/15 text-[var(--acc-cyan)]",
    };
  }
  return {
    content: (
      <>
        <AlertCircleIcon className="size-2.5" />{" "}
        {status === "create-error"
          ? t("conversation.worktreeSetupHeader.notCreated", "not created")
          : t("conversation.worktreeSetupHeader.setupFailed", "setup failed")}
      </>
    ),
    style: "bg-[var(--acc-red)]/15 text-[var(--acc-red)]",
  };
}

/** What is left of a worktree whose folder is gone. */
export function missingSummary(branchExists: boolean | null, t: UiTranslator): string {
  if (branchExists === true)
    return t(
      "conversation.worktreeSetupHeader.folderRemovedBranchStillExists",
      "Folder removed; branch still exists",
    );
  if (branchExists === false)
    return t(
      "conversation.worktreeSetupHeader.folderAndBranchRemoved",
      "Folder and branch removed",
    );
  return t(
    "conversation.worktreeSetupHeader.folderRemovedBranchStatusUnknown",
    "Folder removed; branch status unknown",
  );
}
