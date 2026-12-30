import { useMemo, type ReactElement } from "react";
import { GitDiffFileTree } from "./GitDiffFileTree";
import type { ViewedProgressProps } from "./GitDiffToolbar";
import type { DiffData, LoadedDiffViewerProps } from "./useDiffContentRenderer";
import type { useDiffViewerNavigation } from "./useDiffViewerNavigation";
import type { GitFileIndexActions } from "./useGitFileIndexActions";

export type LoadedDiffViewerWithProgress = LoadedDiffViewerProps & {
  progress: ViewedProgressProps | undefined;
};

/** The list of changed files, beside the diff. */
export function useDiffFileTree(
  { data, fileList, openFileInEditor, progress }: LoadedDiffViewerWithProgress,
  navigation: ReturnType<typeof useDiffViewerNavigation>,
  indexActions: GitFileIndexActions,
  indexMutable: boolean,
): ReactElement {
  return useMemo(
    () => (
      <GitDiffFileTree
        model={navigation.tree.model}
        files={data.changedFiles}
        expandedFiles={navigation.expandedFiles}
        indexActions={indexActions}
        displayMode={navigation.tree.displayMode}
        isDisplayModePending={navigation.tree.isDisplayModePending}
        onDisplayModeChange={navigation.tree.setDisplayMode}
        resolveFilePath={navigation.tree.resolveFilePath}
        onToggleExpand={navigation.toggleFile}
        onOpenFileInEditor={openFileInEditor}
        onCollapse={fileList.isControlled ? undefined : fileList.collapse}
        progress={progress}
        stageCheckboxesEnabled={indexMutable}
      />
    ),
    [
      data.changedFiles,
      fileList,
      indexActions,
      indexMutable,
      navigation,
      openFileInEditor,
      progress,
    ],
  );
}

/**
 * Undefined for a commit, whose files are not marked viewed, and for an empty
 * diff. Built from its numbers: `data` is a new object on every render.
 */
export function useViewedProgress(data: DiffData): ViewedProgressProps | undefined {
  const supported = data.selectedCommit === null && data.changedFiles.length > 0;
  const viewedCount = data.viewedFilesSet.size;
  const fileCount = data.changedFiles.length;
  const isPending = data.markViewed.isPending || data.unmarkViewed.isPending;
  return useMemo(
    () => (supported ? { viewedCount, fileCount, isPending } : undefined),
    [fileCount, isPending, supported, viewedCount],
  );
}
