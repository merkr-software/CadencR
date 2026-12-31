import { translateUi } from "@/lib/i18n/ui";
/**
 * Save-As flow for "untitled" scratch buffers (the CMD+N → type → CMD+S
 * path). Opens the native save dialog via the desktop bridge, computes a
 * project-relative path, posts to `/api/editor/write`, then asks the
 * editor store to swap the untitled tab identity for the real file path.
 *
 * Save-As deliberately keeps newly saved untitled scratch buffers inside the
 * feature's project folder (enforced client-side via `relativeToProject`) even
 * though `/api/editor/write` also supports saving existing external/symlinked files.
 */
import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { needsProtection } from "@/stores/editor-helpers";
import { readFileResponseFromContent } from "./editor-file-cache";
import { unsavedChangesError } from "./editorSaveRegistry";
import { toast } from "@/lib/toast";
import { relativeToProject } from "@/lib/relative-path";
import { getReadFileQueryKey, useWriteFile, useGetFeatureWorkingDir } from "@/api/generated";
import { useEditorStore } from "@/stores/editor-store";
import { desktopBridge } from "@/lib/desktop-bridge";
import { toastError } from "@/lib/api-errors";

interface SaveAsDialogOptions {
  projectId: number;
  featureId: number;
  paneId: string;
}

interface SaveAsDialogResult {
  /** Opens the dialog, writes the chosen file, and converts the tab.
   *  Returns false when cancelled or after reporting an error. */
  saveAs: (
    untitledPath: string,
    suggestedName: string,
    content: string,
    isCurrent: () => boolean,
  ) => Promise<boolean>;
  /** Loading state for the write API call — surface in the status bar. */
  isSaving: boolean;
}

async function pickSaveAsRelativePath(
  projectRoot: string,
  suggestedName: string,
): Promise<{ chosenPath: string; relative: string } | null> {
  let chosenPath: string | null;
  try {
    chosenPath = await desktopBridge.showSaveDialog({
      defaultPath: `${projectRoot.replace(/[\\/]+$/, "")}/${suggestedName}`,
      title: translateUi("workspace.editor.useSaveAsDialog.title", "Save File As"),
    });
  } catch (err) {
    toastError(
      err,
      translateUi("workspace.editor.useSaveAsDialog.dialogFailed", "Failed to open save dialog"),
    );
    return null;
  }
  if (!chosenPath) return null; // user canceled

  const relative = relativeToProject(chosenPath, projectRoot);
  if (relative === null || relative.length === 0) {
    toast.error(
      translateUi(
        "workspace.editor.useSaveAsDialog.outsideProject",
        "File must be saved inside the project folder.",
      ),
    );
    return null;
  }
  return { chosenPath, relative };
}

export function useSaveAsDialog({
  projectId,
  featureId,
  paneId,
}: SaveAsDialogOptions): SaveAsDialogResult {
  const { mutateAsync, isPending } = useWriteFile();
  const client = useQueryClient();
  const convertUntitledToFile = useEditorStore((s) => s.convertUntitledToFile);

  const cwdQuery = useGetFeatureWorkingDir(
    featureId,
    { project_id: projectId },
    { query: { enabled: Boolean(featureId && projectId), refetchOnWindowFocus: false } },
  );
  const projectRoot = cwdQuery.data?.path ?? null;

  const saveAs = useCallback(
    async (
      untitledPath: string,
      suggestedName: string,
      content: string,
      isCurrent: () => boolean,
    ): Promise<boolean> => {
      if (!projectRoot) {
        toast.error(
          translateUi(
            "workspace.editor.useSaveAsDialog.directoryLoading",
            "Project working directory not loaded yet — try again.",
          ),
        );
        return false;
      }
      const picked = await pickSaveAsRelativePath(projectRoot, suggestedName);
      if (!picked) return false;
      const { chosenPath, relative } = picked;

      const panes = useEditorStore.getState().features[featureId]?.panes ?? {};
      if (
        !isCurrent() ||
        Object.values(panes).some((pane) =>
          pane.tabs.some((tab) => tab.filePath === relative && needsProtection(tab)),
        )
      )
        throw unsavedChangesError();

      let revision: string;
      try {
        const created = await mutateAsync({
          data: {
            project_id: projectId,
            feature_id: featureId,
            file_path: relative,
            expected_revision: "missing",
            content,
          },
        });
        revision = created.revision;
      } catch (err) {
        toastError(
          err,
          translateUi("workspace.editor.useSaveAsDialog.saveFailed", "Failed to save file"),
          { projectId, featureId },
        );
        return false;
      }

      const queryKey = getReadFileQueryKey({
        project_id: projectId,
        feature_id: featureId,
        file_path: relative,
      });
      await client.cancelQueries({ queryKey, exact: true });
      client.setQueryData(
        queryKey,
        readFileResponseFromContent(content, revision, undefined, {
          resolved_path: chosenPath,
          origin: "workspace",
          readonly: false,
          remapped: false,
        }),
      );
      void client.invalidateQueries({ queryKey, exact: true });
      if (!isCurrent()) throw unsavedChangesError();
      convertUntitledToFile(featureId, paneId, untitledPath, relative);
      return true;
    },
    [projectRoot, projectId, featureId, paneId, mutateAsync, client, convertUntitledToFile],
  );

  return useMemo(() => ({ saveAs, isSaving: isPending }), [saveAs, isPending]);
}
