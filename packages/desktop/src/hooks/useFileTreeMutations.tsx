import { translateUi } from "@/lib/i18n/ui";
import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import {
  getReadFileQueryKey,
  resolveEditorPath,
  useCreateEditorFile,
  useCreateEditorFolder,
  useRenameEditorPath,
  useMoveEditorPath,
  useTrashEditorPath,
  type ReadFileResponse,
} from "@/api/generated";
import {
  apiErrorDetailString,
  apiErrorMessage,
  stripElectronIpcPrefix,
  toastError,
} from "@/lib/api-errors";
import { desktopBridge } from "@/lib/desktop-bridge";
import { isAbsolutePath } from "@/lib/relative-path";
import { invalidateByExactUrl, invalidateByUrlPrefix } from "@/lib/queryClient";

export type FileTreeMutations = ReturnType<typeof useFileTreeMutations>;

/**
 * Centralized mutations for file-tree edit operations and the
 * "Reveal in Finder" desktop command. Every mutation invalidates the
 * `/api/editor/tree` cache on success so the tree refreshes via the
 * canonical refetch (no optimistic updates — see `no-optimistic-updates.md`).
 * Errors surface as toasts (see `error-handling.md`).
 *
 * The prefix `"/api/editor/tree"` covers both the per-directory `tree` query
 * (still used by ad-hoc callers) and the recursive `tree-all` query the
 * pierre file tree reads from.
 *
 * In lazy mode (giant repos, where `tree-all` is disabled and the tree loads
 * per-directory), we invalidate only the exact per-directory `tree` queries so
 * mutations refresh the affected folders without re-triggering the disabled
 * `tree-all` / `tree-count` queries.
 */
export function useFileTreeMutations(projectId: number, featureId: number, lazyMode = false) {
  const qc = useQueryClient();

  function invalidateTree(): Promise<void> {
    return lazyMode
      ? invalidateByExactUrl(qc, "/api/editor/tree")
      : invalidateByUrlPrefix(qc, "/api/editor/tree");
  }

  const createFile = useCreateEditorFile({
    mutation: {
      onSuccess: () => {
        void invalidateTree();
        toast.success(translateUi("workspace.editor.fileActions.fileCreated", "File created"), {
          scope: { projectId, featureId },
        });
      },
      onError: (err) =>
        toast.error(
          apiErrorMessage(
            err,
            translateUi("workspace.editor.fileActions.createFileFailed", "Failed to create file"),
          ),
          { scope: { projectId, featureId } },
        ),
    },
  });

  const createFolder = useCreateEditorFolder({
    mutation: {
      onSuccess: () => {
        void invalidateTree();
        toast.success(translateUi("workspace.editor.fileActions.folderCreated", "Folder created"), {
          scope: { projectId, featureId },
        });
      },
      onError: (err) =>
        toast.error(
          apiErrorMessage(
            err,
            translateUi(
              "workspace.editor.fileActions.createFolderFailed",
              "Failed to create folder",
            ),
          ),
          { scope: { projectId, featureId } },
        ),
    },
  });

  const rename = useRenameEditorPath({
    mutation: {
      onSuccess: () => {
        void invalidateTree();
      },
      onError: (err) =>
        toast.error(
          apiErrorMessage(
            err,
            translateUi("workspace.editor.fileActions.renameFailed", "Failed to rename"),
          ),
          { scope: { projectId, featureId } },
        ),
    },
  });

  const move = useMoveEditorPath({
    mutation: {
      onSuccess: () => {
        void invalidateTree();
      },
      onError: (err) =>
        toast.error(
          apiErrorMessage(
            err,
            translateUi("workspace.editor.fileActions.moveFailed", "Failed to move"),
          ),
          { scope: { projectId, featureId } },
        ),
    },
  });

  const trash = useTrashEditorPath({
    mutation: {
      onSuccess: () => {
        void invalidateTree();
        toast.success(translateUi("workspace.editor.fileActions.movedToTrash", "Moved to trash"), {
          scope: { projectId, featureId },
        });
      },
      onError: (err) =>
        toast.error(
          apiErrorMessage(
            err,
            translateUi("workspace.editor.fileActions.trashFailed", "Failed to move to trash"),
          ),
          { scope: { projectId, featureId } },
        ),
    },
  });

  const reveal = useRevealInFileManager(projectId, featureId);

  // Memoize the return so consumers get stable refs and downstream
  // `React.memo` actually short-circuits.
  return useMemo(
    () => ({ createFile, createFolder, rename, move, trash, reveal }),
    [createFile, createFolder, rename, move, trash, reveal],
  );
}

function revealFallbackMessage(): string {
  return translateUi(
    "workspace.editor.fileActions.revealFailed",
    "Failed to reveal in file manager",
  );
}

/** Reveal a resolved absolute disk path in the OS file manager, surfacing errors as a toast. */
export async function revealAbsolutePath(
  absolutePath: string,
  errorOverride?: unknown,
): Promise<void> {
  try {
    await desktopBridge.revealInFinder(absolutePath);
  } catch (revealErr) {
    const source = errorOverride ?? revealErr;
    const rawMessage = apiErrorMessage(source, revealFallbackMessage());
    toast.error(stripElectronIpcPrefix(rawMessage) || revealFallbackMessage());
  }
}

export function useRevealInFileManager(projectId: number, featureId: number) {
  const qc = useQueryClient();

  return useCallback(
    async (filePath: string) => {
      const cached = qc.getQueryData<ReadFileResponse>(
        getReadFileQueryKey({ project_id: projectId, feature_id: featureId, file_path: filePath }),
      );
      if (cached?.resolved_path) {
        await revealAbsolutePath(cached.resolved_path);
        return;
      }

      try {
        const resolved = await resolveEditorPath({
          project_id: projectId,
          feature_id: featureId,
          file_path: filePath,
          allow_fallback: true,
        });
        await revealAbsolutePath(resolved.resolved_path);
      } catch (resolveErr) {
        // Broken symlinks return their canonical link path in `details.resolved_path`,
        // allowing Electron's `lstat`-based reveal without an extra root lookup.
        const detailPath = apiErrorDetailString(resolveErr, "resolved_path");
        const fallbackPath = detailPath ?? (isAbsolutePath(filePath) ? filePath : null);
        if (fallbackPath) {
          await revealAbsolutePath(fallbackPath, resolveErr);
          return;
        }
        toastError(resolveErr, revealFallbackMessage());
      }
    },
    [featureId, projectId, qc],
  );
}
