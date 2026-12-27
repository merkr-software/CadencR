import { translateUi, useUiTranslation } from "@/lib/i18n/ui";
import type { ReactNode } from "react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowRightIcon,
  BrushCleaningIcon,
  FolderGit2Icon,
  GitBranchIcon,
  GitPullRequestIcon,
  MailCheckIcon,
  MailIcon,
  PinIcon,
  PencilIcon,
  PinOffIcon,
  TagIcon,
  TrashIcon,
  TypeIcon,
  XIcon,
} from "lucide-react";
import { ContextMenuSeparator } from "@/components/ui/context-menu";
import { OpenInGridMenu } from "@/components/agents-view/OpenInGridMenu";
import { ContextMenuActionItem } from "@/components/ContextMenuActionItem";
import {
  useListArchiveCleanups,
  type Feature,
  type FeatureWorktreeInfo,
  type PrSummary,
} from "@/api/generated";
import { useArchiveCleanupReviewStore } from "@/stores/archive-cleanup-review-store";
import { closeFeatureActivityNoun } from "@/lib/feature-activity-close";
import { useProjectGit } from "@/hooks/useProjectGit";
import { copyToClipboard } from "@/lib/clipboard";
import { openPullRequestExternally, prNoun } from "@/lib/pr-merge";
import { archiveActionLabel, pinActionLabel } from "@/components/ProjectFeatureRowParts";
import { useIsFeatureMarked, useUnreadStore } from "@/stores/unread-store";
import { useSidebarRenameStore } from "@/stores/sidebar-rename-store";

interface ProjectFeatureContextMenuProps {
  feature: Feature;
  liveTitle: string | undefined;
  worktree: FeatureWorktreeInfo | undefined;
  /** Open proposal on the feature's branch, when the forge poller found one. */
  pullRequest: PrSummary | null | undefined;
  isArchived: boolean;
  isPinned: boolean;
  hasActivity: boolean;
  shellCount: number;
  browserCount: number;
  downloadCount: number;
  onNavigate: (feature: Feature) => void;
  onTogglePin: (featureId: number, pinned: boolean) => void;
  onStartLabelEditAfterMenuClose: () => void;
  onCloseActivity: (
    featureId: number,
    shellCount: number,
    browserCount: number,
    downloadCount: number,
  ) => void;
  onUnarchive: (featureId: number) => void;
  onArchiveOrDelete: (featureId: number) => void;
}

export function ProjectFeatureContextMenu({
  feature,
  liveTitle,
  worktree,
  pullRequest,
  isArchived,
  isPinned,
  hasActivity,
  shellCount,
  browserCount,
  downloadCount,
  onNavigate,
  onTogglePin,
  onStartLabelEditAfterMenuClose,
  onCloseActivity,
  onUnarchive,
  onArchiveOrDelete,
}: ProjectFeatureContextMenuProps): ReactNode {
  const { t } = useUiTranslation();
  const { hasGit } = useProjectGit(feature.project_id);
  const featureTitle = liveTitle ?? feature.title;
  const branch = worktree?.worktree_branch ?? "";
  const worktreePath = worktree?.worktree_path ?? "";
  return (
    <>
      <ContextMenuActionItem icon={ArrowRightIcon} onSelect={() => onNavigate(feature)}>
        {t("common.open", "Open")}
      </ContextMenuActionItem>
      {!isArchived && <OpenInGridMenu feature={feature} />}
      {!isArchived && (
        <ContextMenuActionItem
          icon={isPinned ? PinOffIcon : PinIcon}
          onSelect={() => onTogglePin(feature.id, !isPinned)}
        >
          {pinActionLabel(isPinned)}
        </ContextMenuActionItem>
      )}
      <ContextMenuActionItem
        icon={PencilIcon}
        onSelect={() => useSidebarRenameStore.getState().open(feature.id)}
      >
        {t("project.featureContextMenu.rename", "Rename")}
      </ContextMenuActionItem>
      <MarkReadItem featureId={feature.id} />
      <ContextMenuActionItem icon={TagIcon} onSelect={onStartLabelEditAfterMenuClose}>
        {t("sidebar.projectFeatureRowParts.setLabel", "Set label")}
      </ContextMenuActionItem>
      {hasActivity && (
        <ContextMenuActionItem
          icon={XIcon}
          onSelect={() => onCloseActivity(feature.id, shellCount, browserCount, downloadCount)}
        >
          {t("project.featureContextMenu.closeActivity", "Close {{activity}}", {
            activity: closeFeatureActivityNoun(shellCount, browserCount, downloadCount),
          })}
        </ContextMenuActionItem>
      )}
      <ContextMenuSeparator />
      {hasGit && pullRequest && <PullRequestItem pullRequest={pullRequest} />}
      {hasGit && <CopyWorktreeItems branch={branch} worktreePath={worktreePath} />}
      <CopyTitleItem featureTitle={featureTitle} />
      <ContextMenuSeparator />
      {isArchived && <ReviewCleanupItem featureId={feature.id} />}
      {isArchived && (
        <ContextMenuActionItem icon={ArchiveRestoreIcon} onSelect={() => onUnarchive(feature.id)}>
          {t("project.featureContextMenu.unarchive", "Unarchive")}
        </ContextMenuActionItem>
      )}
      <ContextMenuActionItem
        icon={isArchived ? TrashIcon : ArchiveIcon}
        variant="destructive"
        onSelect={() => onArchiveOrDelete(feature.id)}
      >
        {archiveActionLabel(isArchived)}
      </ContextMenuActionItem>
    </>
  );
}

function PullRequestItem({ pullRequest }: { pullRequest: PrSummary }): ReactNode {
  const { t } = useUiTranslation();
  const request = prNoun(pullRequest);
  const number = pullRequest.number;
  const label =
    request === "pull request"
      ? t("project.featureContextMenu.openPullRequest", "Open pull request #{{number}}", { number })
      : request === "merge request"
        ? t("project.featureContextMenu.openMergeRequest", "Open merge request #{{number}}", {
            number,
          })
        : t("project.featureContextMenu.openRequest", "Open {{request}} #{{number}}", {
            request,
            number,
          });

  return (
    <ContextMenuActionItem
      icon={GitPullRequestIcon}
      onSelect={() => void openPullRequestExternally(pullRequest)}
    >
      {label}
    </ContextMenuActionItem>
  );
}

function CopyWorktreeItems({
  branch,
  worktreePath,
}: {
  branch: string;
  worktreePath: string;
}): ReactNode {
  const { t } = useUiTranslation();
  return (
    <>
      <ContextMenuActionItem
        icon={GitBranchIcon}
        disabled={!branch}
        onSelect={() =>
          void copyToClipboard(
            branch,
            translateUi("project.featureContextMenu.branchCopied", "Branch copied"),
          )
        }
      >
        {t("project.featureContextMenu.copyBranch", "Copy branch")}
      </ContextMenuActionItem>
      <ContextMenuActionItem
        icon={FolderGit2Icon}
        disabled={!worktreePath}
        onSelect={() =>
          void copyToClipboard(
            worktreePath,
            translateUi("project.featureContextMenu.worktreePathCopied", "Worktree path copied"),
          )
        }
      >
        {t("project.featureContextMenu.copyWorktreePath", "Copy worktree path")}
      </ContextMenuActionItem>
    </>
  );
}

/** The copy entries of another machine's row: it has no branch or worktree here, so those stay greyed. */
export function CopyRemoteFeatureItems({ featureTitle }: { featureTitle: string }): ReactNode {
  return (
    <>
      <CopyWorktreeItems branch="" worktreePath="" />
      <CopyTitleItem featureTitle={featureTitle} />
    </>
  );
}

function CopyTitleItem({ featureTitle }: { featureTitle: string }): ReactNode {
  const { t } = useUiTranslation();
  return (
    <ContextMenuActionItem
      icon={TypeIcon}
      disabled={!featureTitle}
      onSelect={() =>
        void copyToClipboard(
          featureTitle,
          translateUi("project.featureContextMenu.featureTitleCopied", "Feature title copied"),
        )
      }
    >
      {t("project.featureContextMenu.copyFeatureTitle", "Copy feature title")}
    </ContextMenuActionItem>
  );
}

/** An archived conversation whose cleanup has steps left (see `ArchiveCleanupNotices`). */
function ReviewCleanupItem({ featureId }: { featureId: number }): ReactNode {
  const { t } = useUiTranslation();
  const { data: unsettled = false } = useListArchiveCleanups({
    query: {
      retry: false,
      select: (cleanups) => cleanups.some((cleanup) => cleanup.feature_id === featureId),
    },
  });
  if (!unsettled) return null;
  return (
    <ContextMenuActionItem
      icon={BrushCleaningIcon}
      onSelect={() => useArchiveCleanupReviewStore.getState().open(featureId)}
    >
      {t("project.featureContextMenu.reviewArchiveCleanup", "Review archive cleanup…")}
    </ContextMenuActionItem>
  );
}

/**
 * Mark as unread keeps a conversation in "For me" even while it is open: only
 * opening it again reads it.
 */
function MarkReadItem({ featureId }: { featureId: number }): ReactNode {
  const { t } = useUiTranslation();
  const isMarked = useIsFeatureMarked(featureId);
  return isMarked ? (
    <ContextMenuActionItem
      icon={MailCheckIcon}
      onSelect={() => useUnreadStore.getState().toggleMarked(featureId)}
    >
      {t("project.featureContextMenu.markAsRead", "Mark as read")}
    </ContextMenuActionItem>
  ) : (
    <ContextMenuActionItem
      icon={MailIcon}
      onSelect={() => useUnreadStore.getState().toggleMarked(featureId)}
    >
      {t("project.featureContextMenu.markAsUnread", "Mark as unread")}
    </ContextMenuActionItem>
  );
}
