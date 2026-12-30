import { useUiTranslation } from "@/lib/i18n/ui";
import type { ReactElement } from "react";
import { NumStat } from "@/components/NumStat";
import type { PrIndicatorTone } from "@/components/PrStatusIndicators";
import { Skeleton } from "@/components/ui/skeleton";
import { SidePanelToggle } from "@/components/view-tabs/SidePanelToggle";
import { VIEW_ROW_CLASS } from "@/components/view-tabs/view-tab-classes";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/hooks/useIsMobile";
import { GitTabToggle, type GitViewMode } from "./GitTabToggle";
import { PhoneGitViewPicker } from "./PhoneGitViewPicker";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";

export interface GitTabToolbarProps {
  viewMode: GitViewMode;
  onViewModeChange: (next: GitViewMode) => void;
  targetBranch: string | undefined;
  prLabel: string | undefined;
  prNumber: number | undefined;
  prTone: PrIndicatorTone;
  prAttention: boolean;
  prOtherCount: number;
  prOtherTone: PrIndicatorTone;
  uncommittedCount: number | undefined;
  conflictCount: number;
  /** Set while a view switch is being persisted; identifies which tab. */
  pendingViewMode: GitViewMode | null;
  /** List views drive their own per-row stats and have no file list. */
  isListView: boolean;
  fileListCollapsed: boolean;
  isFileListCollapseLoading: boolean;
  onToggleFileList: () => void;
  stats: {
    isLoading: boolean;
    isError: boolean;
    additions?: number;
    deletions?: number;
    partial?: boolean;
    /** No diff to measure (its target branch does not exist): show nothing. */
    hidden?: boolean;
  };
  /** Where the diff below puts its own controls (`DiffToolbarSlotProvider`). */
  diffControls?: ReactElement;
}

/**
 * File-list toggle first, navigation next, diff size last — the toggle leads
 * because it sits directly above the sidebar it collapses.
 */
export function GitTabToolbar({
  viewMode,
  onViewModeChange,
  targetBranch,
  prLabel,
  prNumber,
  prTone,
  prAttention,
  prOtherCount,
  prOtherTone,
  uncommittedCount,
  conflictCount,
  pendingViewMode,
  isListView,
  fileListCollapsed,
  isFileListCollapseLoading,
  onToggleFileList,
  stats,
  diffControls,
}: GitTabToolbarProps): ReactElement {
  const phone = useIsMobile();
  if (phone) {
    // Phone layout: no file list beside the diff to toggle, and the views in
    // a sheet behind one 44px button instead of a strip of 24px tabs.
    return (
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border pr-3 pl-1">
        <PhoneGitViewPicker
          value={viewMode}
          onChange={onViewModeChange}
          targetBranch={targetBranch}
          prLabel={prLabel}
          prNumber={prNumber}
          prTone={prTone}
          uncommittedCount={uncommittedCount}
          conflictCount={conflictCount}
          pendingViewMode={pendingViewMode}
        />
        {!isListView && (
          <div className="ml-auto flex items-center gap-2">
            <GitToolbarNumStat {...stats} />
            {diffControls}
          </div>
        )}
      </div>
    );
  }
  // `@container`: the tabs adapt to the width of this row, not of the window.
  return (
    <div className={cn("@container gap-1", VIEW_ROW_CLASS)}>
      <FileListToggle
        collapsed={fileListCollapsed}
        loading={isFileListCollapseLoading}
        unavailable={isListView}
        onToggle={onToggleFileList}
      />
      <GitTabToggle
        value={viewMode}
        onChange={onViewModeChange}
        targetBranch={targetBranch}
        prLabel={prLabel}
        prNumber={prNumber}
        prTone={prTone}
        prAttention={prAttention}
        prOtherCount={prOtherCount}
        prOtherTone={prOtherTone}
        uncommittedCount={uncommittedCount}
        conflictCount={conflictCount}
        pendingValue={pendingViewMode}
      />
      {!isListView && (
        <div className="ml-auto flex shrink-0 items-center gap-2 pl-1">
          <GitToolbarNumStat {...stats} />
          {diffControls}
        </div>
      )}
    </div>
  );
}

/**
 * The file list's collapse control. It stays on screen in the views that have no
 * file list rather than blanking out: a control that disappears reads as one the
 * app lost, and the disabled state says what the empty slot could not — that
 * this view simply has nothing to collapse.
 */
function FileListToggle({
  collapsed,
  loading,
  unavailable,
  onToggle,
}: {
  collapsed: boolean;
  loading: boolean;
  /** List views (commits, branches, stashes) render no file list. */
  unavailable: boolean;
  onToggle: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const keys = useShortcutKeys("diff-toggle-sidebar");
  const label = unavailable
    ? t("workspace.git.gitTabToolbar.noFileListInThisView", "No file list in this view")
    : collapsed
      ? t("workspace.git.gitTabToolbar.showFileList", "Show file list")
      : t("workspace.git.gitTabToolbar.hideFileList", "Hide file list");
  return (
    <SidePanelToggle
      open={!collapsed}
      label={label}
      keys={keys}
      disabled={loading}
      unavailable={unavailable}
      onToggle={onToggle}
    />
  );
}

/**
 * The diff's size. Loading shows a skeleton at the number's own width rather
 * than the words "Loading stats…" — the line is two short numbers, and text
 * twice their length shifts the toggle beside it every time the watcher ticks.
 */
function GitToolbarNumStat({
  isLoading,
  isError,
  additions,
  deletions,
  partial,
  hidden = false,
}: GitTabToolbarProps["stats"]): ReactElement | null {
  const { t } = useUiTranslation();
  if (hidden) return null;
  if (isLoading) {
    return (
      <Skeleton
        className="h-3.5 w-16 shrink-0 rounded"
        role="status"
        aria-label={t("workspace.git.gitTabToolbar.loadingDiffStats", "Loading diff stats")}
      />
    );
  }
  if (isError) {
    return (
      <span className="shrink-0 text-xs text-destructive">
        {t("workspace.git.gitTabToolbar.statsUnavailable", "Stats unavailable")}
      </span>
    );
  }
  return (
    <NumStat
      additions={additions}
      deletions={deletions}
      hideZero={false}
      notice={partial ? t("workspace.git.gitTabToolbar.partialStats", "Partial stats") : undefined}
      className="shrink-0 text-[11.5px] @max-[24rem]:hidden"
    />
  );
}
