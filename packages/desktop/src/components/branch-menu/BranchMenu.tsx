/**
 * Everything about where a conversation works: the branch checked out, its
 * target, the pull requests and other branches attached to the conversation,
 * and the worktree with its setup. What takes a choice or a long read (a
 * target, a branch, a pull request, the setup's log) swaps the menu for it in
 * place, with a way back.
 *
 * Switching branches is deliberately not offered: a worktree-free
 * conversation shares the project's checkout, and moving it from here would
 * move every other conversation working in that directory.
 */
import { useCallback, useState, type ReactElement, type ReactNode } from "react";
import { ArrowLeftIcon } from "lucide-react";

import type { ThreadBranch } from "@/api/generated";
import { Button } from "@/components/ui/button";
import { attachProposalLabel } from "@/components/git-actions/pull-request/pullRequestLabels";
import type { WorktreeSetupState } from "@/hooks/useWorktreeSetup";
import { UiTrans, useUiTranslation } from "@/lib/i18n/ui";
import { selectGitDisplayStatus, useGitStatusStore } from "@/stores/useGitStatusStore";
import { LinkBranchPicker, TargetBranchPicker } from "./BranchPicker";
import { BranchMenuHome } from "./BranchMenuHome";
import { PullRequestPicker } from "./PullRequestPicker";
import { WorktreeSetupView } from "./WorktreeSetupView";

export type BranchMenuView =
  | { kind: "home" }
  | { kind: "target"; branch: ThreadBranch }
  | { kind: "link-branch" }
  | { kind: "link-pr" }
  | { kind: "setup" };

const HOME: BranchMenuView = { kind: "home" };

export interface BranchMenuProps {
  featureId: number;
  projectId: number;
  worktree: WorktreeSetupState | null;
  /** Opened on one of its pages (a phone sheet's row): leaving that page closes the menu. */
  initialView?: BranchMenuView;
  onClose: () => void;
}

export function BranchMenu({
  featureId,
  projectId,
  worktree,
  initialView = HOME,
  onClose,
}: BranchMenuProps): ReactElement {
  const { t } = useUiTranslation();
  const hostLabel = useGitStatusStore(selectGitDisplayStatus(featureId))?.action_label;
  const [view, setView] = useState(initialView);
  const direct = initialView.kind !== "home";
  const back = useCallback(() => (direct ? onClose() : setView(HOME)), [direct, onClose]);
  const onBack = direct ? undefined : back;

  switch (view.kind) {
    case "target":
      return (
        <MenuPage
          onBack={onBack}
          title={
            <UiTrans
              i18nKey="workspace.git.threadBranchesPanel.targetFor"
              defaults="Target for <branch>{{branch}}</branch>"
              values={{ branch: view.branch.name }}
              components={{ branch: <span className="font-mono" /> }}
            />
          }
        >
          <TargetBranchPicker
            featureId={featureId}
            projectId={projectId}
            branch={view.branch.name}
            currentTarget={view.branch.target_branch}
            onPicked={back}
          />
        </MenuPage>
      );
    case "link-branch":
      return (
        <MenuPage
          onBack={onBack}
          title={t("workspace.git.threadBranchesPanel.linkABranch", "Link a branch")}
        >
          <LinkBranchPicker featureId={featureId} projectId={projectId} onLinked={back} />
        </MenuPage>
      );
    case "link-pr":
      return (
        <MenuPage onBack={onBack} title={attachProposalLabel(hostLabel, t)}>
          <PullRequestPicker featureId={featureId} onAttached={back} />
        </MenuPage>
      );
    case "setup":
      return (
        <MenuPage
          onBack={onBack}
          title={t("conversation.worktreeSetupHeader.worktreeSetup", "Worktree setup")}
        >
          {worktree && <WorktreeSetupView featureId={featureId} worktree={worktree} />}
        </MenuPage>
      );
    case "home":
      return <BranchMenuHome featureId={featureId} worktree={worktree} onView={setView} />;
  }
}

function MenuPage({
  onBack,
  title,
  children,
}: {
  onBack: (() => void) | undefined;
  title: ReactNode;
  children: ReactNode;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div className="flex min-h-0 flex-col phone:overflow-y-auto">
      <div className="flex min-h-9 min-w-0 shrink-0 items-center gap-1 border-b px-1.5 py-1.5 phone:min-h-11 phone:py-0">
        {onBack && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="phone:size-11"
            aria-label={t("workspace.git.branchMenu.back", "Back")}
            onClick={onBack}
          >
            <ArrowLeftIcon />
          </Button>
        )}
        <p className="min-w-0 truncate px-1 text-xs font-medium phone:px-2.5 phone:py-1 phone:text-sm phone:whitespace-normal phone:wrap-anywhere">
          {title}
        </p>
      </div>
      {children}
    </div>
  );
}
