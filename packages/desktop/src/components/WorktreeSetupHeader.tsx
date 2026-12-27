import { type UiTranslator, useUiTranslation } from "@/lib/i18n/ui";
import type { ReactElement } from "react";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  GitBranchIcon,
  Loader2Icon,
} from "lucide-react";
import { setupProgress } from "@/components/agent-session/launch/launch-labels";
import { Badge } from "@/components/ui/badge";
import { CopyButton } from "@/components/CopyButton";
import type { LaunchSetup } from "@/lib/launch/launch-plan";
import { cn } from "@/lib/utils";

export interface WorktreeSetupHeaderProps {
  branch: string;
  branchExists: boolean | null;
  status: WorktreeSetupDisplayStatus;
  /** How far the setup commands are; its error is the badge's tooltip. */
  setup?: LaunchSetup | null;
  /** Why the worktree could not be made: the badge's tooltip then. */
  createError?: string | null;
  isOpen: boolean;
  onToggle: () => void;
  className?: string;
}

export type WorktreeSetupDisplayStatus =
  | "creating"
  | "setting-up"
  | "checking"
  | "ready"
  | "removed"
  | "health-error"
  | "create-error"
  | "setup-error";

/**
 * One-line worktree summary on a two-column grid: the chevron in a leading
 * column, the branch row beside it. Unpadded — the feature header joins the
 * grid as a subgrid so the chevron shares its project-badge column.
 */
export function WorktreeSetupHeader({
  branch,
  branchExists,
  status,
  setup,
  createError,
  isOpen,
  onToggle,
  className,
}: WorktreeSetupHeaderProps): ReactElement {
  const { t } = useUiTranslation();
  const missing = status === "removed" ? missingSummary(branchExists, t) : null;
  return (
    <div
      className={cn(
        "grid min-h-5 min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 text-xs",
        className,
      )}
    >
      {/* Pointer twin of the branch toggle; its negative margins keep the
          leading column as narrow as the badge it sits under. */}
      <button
        type="button"
        tabIndex={-1}
        aria-hidden
        onClick={onToggle}
        className="-mx-0.5 flex justify-self-center text-foreground/40 hover:text-foreground/70"
      >
        <ChevronRightIcon
          className={cn("size-3.5 transition-transform duration-200", isOpen && "rotate-90")}
        />
      </button>
      <div className="flex min-w-0 items-center gap-1.5">
        <button
          type="button"
          aria-expanded={isOpen}
          title={branch || undefined}
          onClick={onToggle}
          className="flex min-w-0 items-center gap-1.5 rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <GitBranchIcon className="size-3.5 shrink-0" />
          {branch ? (
            <>
              <span className="sr-only">
                {t("conversation.worktreeSetupHeader.worktreeSetup", "Worktree setup")}
              </span>
              <span className="truncate font-mono">{branch}</span>
            </>
          ) : (
            <span className="truncate">
              {t("conversation.worktreeSetupHeader.worktreeSetup", "Worktree setup")}
            </span>
          )}
        </button>
        {branch && (
          <CopyButton
            text={branch}
            label={t("conversation.worktreeSetupHeader.copyBranchName", "Copy branch name")}
            copiedLabel={t(
              "conversation.worktreeSetupHeader.copiedBranchName",
              "Copied branch name",
            )}
            idleClassName="text-muted-foreground opacity-70"
            iconClassName="size-3"
            className="shrink-0 hover:text-foreground"
          />
        )}
        <WorktreeSetupBadge status={status} setup={setup} createError={createError} />
        {missing && (
          <span className="min-w-0 truncate text-destructive" title={missing}>
            {missing}
          </span>
        )}
      </div>
    </div>
  );
}

export function WorktreeSetupBadge({
  status,
  setup,
  createError,
}: Pick<WorktreeSetupHeaderProps, "status" | "setup" | "createError">): ReactElement {
  const { t } = useUiTranslation();
  const badge = badgeContent(status, setup, t);
  return (
    <Badge
      variant="secondary"
      title={(status === "setup-error" ? setup?.error : createError) || undefined}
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
      style: "bg-green-500/15 text-green-400",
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
      style: "bg-blue-500/15 text-blue-400",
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
    style: "bg-red-500/15 text-red-400",
  };
}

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
