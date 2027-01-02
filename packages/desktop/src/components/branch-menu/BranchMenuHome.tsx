import { useCallback, type ReactElement, type ReactNode } from "react";
import { GitPullRequestIcon, LinkIcon, type LucideIcon } from "lucide-react";

import type { GitStatusSnapshot, SharedFeatureRef, ThreadBranch } from "@/api/generated";
import { attachProposalLabel } from "@/components/git-actions/pull-request/pullRequestLabels";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { WorktreeSetupState } from "@/hooks/useWorktreeSetup";
import { useUiTranslation } from "@/lib/i18n/ui";
import { prForBranch, threadPrs } from "@/lib/thread-prs";
import { selectGitDisplayStatus, useGitStatusStore } from "@/stores/useGitStatusStore";
import { selectPrStatus, usePrStatusStore } from "@/stores/usePrStatusStore";
import type { BranchMenuView } from "./BranchMenu";
import { BranchMenuRow, BranchMenuRows } from "./BranchMenuRow";
import { BaseRow, CheckoutRow, PullRequestRow, TargetRow } from "./BranchRows";
import { ThreadBranchRow } from "./ThreadBranchRow";
import { useBranchSummary, type BranchSummary } from "./use-branch-summary";
import { WorktreeRows } from "./WorktreeRows";

const NOT_SHARED: readonly SharedFeatureRef[] = [];

interface BranchMenuHomeProps {
  featureId: number;
  worktree: WorktreeSetupState | null;
  onView: (view: BranchMenuView) => void;
}

/** The menu's first page: the branch and its target, the other branches, the worktree. */
export function BranchMenuHome({ featureId, worktree, onView }: BranchMenuHomeProps): ReactElement {
  const snapshot = useGitStatusStore(selectGitDisplayStatus(featureId));
  const summary = useBranchSummary(featureId, worktree);
  const editTarget = useCallback(
    (branch: ThreadBranch) => onView({ kind: "target", branch }),
    [onView],
  );
  return (
    <div className="flex min-h-0 flex-col overflow-y-auto">
      <CurrentBranch
        featureId={featureId}
        worktree={worktree}
        summary={summary}
        snapshot={snapshot}
        onEditTarget={editTarget}
      />
      <OtherBranches featureId={featureId} others={summary.others} onEditTarget={editTarget} />
      <WorktreeRows
        worktree={worktree}
        sharedWith={snapshot?.shared_with ?? NOT_SHARED}
        onShowSetup={() => onView({ kind: "setup" })}
      />
      {snapshot && <AttachCommands snapshot={snapshot} onView={onView} />}
    </div>
  );
}

function CurrentBranch({
  featureId,
  worktree,
  summary: { name, branch, target, pr, known },
  snapshot,
  onEditTarget,
}: {
  featureId: number;
  worktree: WorktreeSetupState | null;
  summary: BranchSummary;
  snapshot: GitStatusSnapshot | undefined;
  onEditTarget: (branch: ThreadBranch) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const base = worktree?.place.base ?? null;
  // What the worktree was forked from says nothing of a branch checked out since.
  const forkedFrom = name !== null && name === worktree?.branch ? base : null;
  const announced = snapshot === undefined || name === null || branch === undefined;
  return (
    <BranchMenuRows label={t("workspace.git.branchMenu.branch", "Branch")}>
      {name ? (
        <CheckoutRow
          featureId={featureId}
          name={name}
          branch={branch}
          // A branch announced for a worktree being made is the conversation's own.
          linked={branch !== undefined || name === worktree?.branch}
        />
      ) : (
        <BranchMenuRow label={t("workspace.git.branchMenu.branch", "Branch")}>
          {known || worktree ? (
            <span className="text-muted-foreground">
              {t("workspace.git.branchMenu.noBranchYet", "Not known yet")}
            </span>
          ) : (
            <Skeleton className="h-3 w-48" />
          )}
        </BranchMenuRow>
      )}
      {!announced && (
        <TargetRow branch={branch} target={target} snapshot={snapshot} onEdit={onEditTarget} />
      )}
      {forkedFrom && (
        <BaseRow featureId={featureId} branch={branch} base={forkedFrom} target={target} />
      )}
      {pr && <PullRequestRow entry={pr} />}
    </BranchMenuRows>
  );
}

function OtherBranches({
  featureId,
  others,
  onEditTarget,
}: {
  featureId: number;
  others: readonly ThreadBranch[];
  onEditTarget: (branch: ThreadBranch) => void;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const prStatus = usePrStatusStore(selectPrStatus(featureId));
  if (others.length === 0) return null;
  const prs = threadPrs(prStatus);
  return (
    <section className="border-t px-3 py-2.5 phone:px-4">
      <h3 className="text-xs text-muted-foreground">
        {t("workspace.git.branchMenu.otherBranches", "Other branches of this conversation")}
      </h3>
      <ul className="pt-1">
        {others.map((branch) => (
          <ThreadBranchRow
            key={branch.name}
            featureId={featureId}
            branch={branch}
            pr={prForBranch(prs, branch)}
            onEditTarget={onEditTarget}
          />
        ))}
      </ul>
    </section>
  );
}

function AttachCommands({
  snapshot,
  onView,
}: {
  snapshot: GitStatusSnapshot;
  onView: (view: BranchMenuView) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div className="flex flex-col border-t p-1">
      {snapshot.has_remote && (
        <MenuCommand Icon={GitPullRequestIcon} onSelect={() => onView({ kind: "link-pr" })}>
          {attachProposalLabel(snapshot.action_label, t)}…
        </MenuCommand>
      )}
      <MenuCommand Icon={LinkIcon} onSelect={() => onView({ kind: "link-branch" })}>
        {t("workspace.git.threadBranchesPanel.linkABranchMenu", "Link a branch…")}
      </MenuCommand>
    </div>
  );
}

function MenuCommand({
  Icon,
  onSelect,
  children,
}: {
  Icon: LucideIcon;
  onSelect: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="w-full justify-start text-xs font-normal phone:h-11 phone:has-[>svg]:px-3 phone:text-sm"
      onClick={onSelect}
    >
      <Icon className="text-muted-foreground" />
      {children}
    </Button>
  );
}
