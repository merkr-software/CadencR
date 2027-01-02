import type { ReactElement } from "react";
import { ChevronRightIcon } from "lucide-react";

import type { SharedFeatureRef } from "@/api/generated";
import {
  placeLabel,
  setupLabel,
  setupProgress,
} from "@/components/agent-session/launch/launch-labels";
import { LaunchSetupTime } from "@/components/agent-session/launch/LaunchGraph";
import { CopyButton } from "@/components/CopyButton";
import type { WorktreeSetupState } from "@/hooks/useWorktreeSetup";
import { useUiTranslation } from "@/lib/i18n/ui";
import { folderName } from "@/lib/project-location";
import { cn } from "@/lib/utils";
import { BRANCH_MENU_BUTTON_CLASS, BranchMenuRow, BranchMenuRows } from "./BranchMenuRow";
import { WorktreeStatusBadge } from "./WorktreeStatusBadge";
import { WorktreeWarnings } from "./WorktreeWarnings";

/** Where the conversation works: its worktree and how its setup went, or the project folder. */
export function WorktreeRows({
  worktree,
  sharedWith,
  onShowSetup,
}: {
  worktree: WorktreeSetupState | null;
  sharedWith: readonly SharedFeatureRef[];
  onShowSetup: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const title = t("workspace.git.branchMenu.worktree", "Worktree");
  return (
    <section className="border-t">
      <BranchMenuRows label={title}>
        <BranchMenuRow label={title}>
          {worktree ? (
            <WorktreePlace worktree={worktree} />
          ) : (
            <span className="text-muted-foreground">
              {t("workspace.git.branchMenu.noWorktree", "None: works in the project folder")}
            </span>
          )}
        </BranchMenuRow>
        {worktree && <SetupRow worktree={worktree} onShow={onShowSetup} />}
      </BranchMenuRows>
      {worktree && (
        <div className="px-3 pb-3 empty:hidden phone:px-4">
          <WorktreeWarnings worktree={worktree} />
        </div>
      )}
      {sharedWith.length > 0 && (
        <p
          data-testid="shared-worktree-indicator"
          className="px-3 pb-3 text-xs text-pretty text-[var(--chip-shared-worktree-fg)] phone:px-4"
        >
          {t(
            "workspace.git.threadBranchesPanel.sharedWorktree",
            "Worktree shared with {{conversations}}. Changes here affect their view too.",
            { conversations: sharedWith.map((other) => other.title).join(", ") },
          )}
        </p>
      )}
    </section>
  );
}

function WorktreePlace({ worktree }: { worktree: WorktreeSetupState }): ReactElement {
  const { t } = useUiTranslation();
  const { path, status, place } = worktree;
  return (
    <>
      {path && (
        <span className="flex min-w-0 items-center gap-1.5">
          {/* The folder is where two worktrees differ. */}
          <span className="min-w-0 font-mono wrap-anywhere" title={path}>
            {folderName(path)}
          </span>
          <CopyButton
            text={path}
            label={t("workspace.git.branchMenu.copyWorktreePath", "Copy the worktree's path")}
            className="hover:text-foreground phone:flex phone:size-11 phone:items-center phone:justify-center"
          />
        </span>
      )}
      {/* "Setup complete" already says that a worktree is ready. */}
      {status !== "ready" && <WorktreeStatusBadge status={status} place={place} />}
    </>
  );
}

function SetupRow({
  worktree: { place },
  onShow,
}: {
  worktree: WorktreeSetupState;
  onShow: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const { setup } = place;
  const started = setup !== null && setup.state !== "pending";
  const progress = setup && setupProgress(setup, t);
  return (
    <BranchMenuRow label={t("workspace.git.branchMenu.setup", "Setup")}>
      <button
        type="button"
        data-worktree-setup-row
        onClick={onShow}
        className={cn(BRANCH_MENU_BUTTON_CLASS, "-mx-1.5 max-w-full px-1.5 hover:bg-accent")}
      >
        <span className={cn("truncate", setup?.state === "error" && "text-[var(--acc-red)]")}>
          {started ? setupLabel(setup.state, t) : placeLabel(place, t)}
        </span>
        {progress && (
          <span className="shrink-0 text-muted-foreground tabular-nums">{progress}</span>
        )}
        {setup && <LaunchSetupTime setup={setup} />}
        <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
    </BranchMenuRow>
  );
}
