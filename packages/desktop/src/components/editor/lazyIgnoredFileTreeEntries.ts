import { useCallback, useMemo } from "react";
import type { FileTree as FileTreeModel } from "@pierre/trees";
import type { FileTreeEntry } from "@/api/generated";
import {
  ROOT_DIR,
  useLazyDirectoryEntries,
  type DirectoryQueryResult,
} from "./useLazyDirectoryEntries";

interface UseLazyIgnoredFileTreeEntriesOptions {
  model: FileTreeModel;
  projectId: number;
  featureId: number;
  trackedEntries: readonly FileTreeEntry[] | undefined;
  onEntriesChange: (entries: readonly FileTreeEntry[]) => void;
  /** Off in lazy-tracked mode, where the whole tree loads on demand instead. */
  enabled?: boolean;
}

function isLazyExpandableDirectory(entry: FileTreeEntry): boolean {
  return entry.is_dir && (entry.is_gitignored || Boolean(entry.is_symlink));
}

function hasIgnoredAncestor(dirPath: string, ignoredDirs: ReadonlySet<string>): boolean {
  if (dirPath === "" || dirPath === ROOT_DIR) return false;
  if (ignoredDirs.has(dirPath)) return true;
  let slash = dirPath.lastIndexOf("/");
  while (slash > 0) {
    if (ignoredDirs.has(dirPath.slice(0, slash))) return true;
    slash = dirPath.lastIndexOf("/", slash - 1);
  }
  return false;
}

/**
 * Gitignored and symlinked directory paths whose contents should load lazily
 * on expand. Unions the fast `tracked` query with the lazily-fetched entries:
 * a tracked-but-ignored directory (issue #41) or symlinked folder is surfaced
 * by the backend in the tracked query without descending into it, yet expanding
 * it must still pull in its children on demand.
 */
export function knownIgnoredDirectoryPaths(
  trackedEntries: readonly FileTreeEntry[] | undefined,
  lazyEntries: readonly FileTreeEntry[],
): readonly string[] {
  const paths = new Set<string>();
  for (const entry of trackedEntries ?? []) {
    if (isLazyExpandableDirectory(entry)) paths.add(entry.path);
  }
  for (const entry of lazyEntries) {
    if (isLazyExpandableDirectory(entry)) paths.add(entry.path);
  }
  return [...paths];
}

export function mergeFileTreeEntries(
  trackedEntries: readonly FileTreeEntry[] | undefined,
  lazyIgnoredEntries: readonly FileTreeEntry[],
): readonly FileTreeEntry[] | undefined {
  if (trackedEntries == null) return lazyIgnoredEntries.length > 0 ? lazyIgnoredEntries : undefined;
  if (lazyIgnoredEntries.length === 0) return trackedEntries;

  const seen = new Set<string>();
  const merged: FileTreeEntry[] = [];
  for (const entry of trackedEntries) {
    seen.add(entry.path);
    merged.push(entry);
  }
  for (const entry of lazyIgnoredEntries) {
    if (seen.has(entry.path)) continue;
    seen.add(entry.path);
    merged.push(entry);
  }
  return merged;
}

interface TrackedTreeIndex {
  paths: ReadonlySet<string>;
  ignoredDirs: ReadonlySet<string>;
}

function indexTrackedEntries(
  trackedEntries: readonly FileTreeEntry[] | undefined,
): TrackedTreeIndex {
  const paths = new Set<string>();
  const ignoredDirs = new Set<string>();
  for (const entry of trackedEntries ?? []) {
    paths.add(entry.path);
    if (entry.is_dir && entry.is_gitignored) ignoredDirs.add(entry.path);
  }
  return { paths, ignoredDirs };
}

export function collectLazyIgnoredEntries(
  queryResults: readonly DirectoryQueryResult[],
  trackedEntries: readonly FileTreeEntry[] | undefined,
  trackedIndex?: TrackedTreeIndex,
): readonly FileTreeEntry[] {
  const index = trackedIndex ?? indexTrackedEntries(trackedEntries);
  const ignoredDirs = new Set(index.ignoredDirs);
  for (const result of queryResults) {
    for (const entry of result.entries ?? []) {
      if (entry.is_dir && entry.is_gitignored) ignoredDirs.add(entry.path);
    }
  }
  const seen = new Set<string>();
  const entries: FileTreeEntry[] = [];

  for (const result of queryResults) {
    const parentIsIgnored = hasIgnoredAncestor(result.dirPath, ignoredDirs);
    for (const entry of result.entries ?? []) {
      if (index.paths.has(entry.path) || seen.has(entry.path)) continue;
      if (result.dirPath === ROOT_DIR && !entry.is_gitignored && !entry.is_symlink) continue;
      seen.add(entry.path);
      entries.push(parentIsIgnored ? { ...entry, is_gitignored: true } : entry);
    }
  }
  return entries;
}

/**
 * Lazily loads the contents of gitignored and symlinked directories
 * (`node_modules`, `target`, worktree symlinks, …) the first time the user
 * expands them, so the fast tracked tree never has to walk them. Children under
 * ignored ancestors are marked ignored while non-ignored symlinked subtrees
 * preserve their non-ignored state.
 */
export function useLazyIgnoredFileTreeEntries({
  model,
  projectId,
  featureId,
  trackedEntries,
  onEntriesChange,
  enabled = true,
}: UseLazyIgnoredFileTreeEntriesOptions): void {
  const trackedIndex = useMemo(() => indexTrackedEntries(trackedEntries), [trackedEntries]);
  const expandableDirectoryPaths = useMemo(
    () => knownIgnoredDirectoryPaths(trackedEntries, []),
    [trackedEntries],
  );

  const collectEntries = useCallback(
    (queryResults: readonly DirectoryQueryResult[]) =>
      collectLazyIgnoredEntries(queryResults, trackedEntries, trackedIndex),
    [trackedEntries, trackedIndex],
  );

  useLazyDirectoryEntries({
    model,
    projectId,
    featureId,
    enabled,
    expandableDirectoryPaths,
    directoryPredicate: isExpandableLoadedDirectory,
    collectEntries,
    onEntriesChange,
  });
}

// Every directory inside `collectedEntries` came from an ignored or symlinked
// subtree that `tree-all` skipped, so any nested folder needs lazy expansion.
function isExpandableLoadedDirectory(entry: FileTreeEntry): boolean {
  return entry.is_dir;
}
