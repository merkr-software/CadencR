/**
 * Builds the `WorkspaceEditHost` the rename flow uses to persist edits.
 *
 * Two persistence paths, matching `applyWorkspaceEdit`:
 * - Open files are saved through the editor save registry (which reads the
 *   live buffer the edit was just applied to). We locate the open buffer by
 *   resolving each tab's path to absolute and matching the edited URI.
 * - Closed files are read/written directly via the backend file routes, gated
 *   client-side to `workspaceRoot` via `relativeToProject` so an LSP server
 *   cannot silently mutate closed files outside the feature worktree.
 */
import { useCallback, useMemo } from "react";
import { readFile, writeFile } from "@/api/generated";
import { useEditorStore } from "@/stores/editor-store";
import { fileUriToPath } from "@/lib/lsp/file-uri";
import { relativeToProject } from "@/lib/relative-path";
import { saveFile } from "../editorSaveRegistry";
import type { WorkspaceEditHost } from "@/lib/lsp/workspace-edit";

interface Args {
  projectId: number;
  featureId: number;
  workspaceRoot: string | null;
}

function joinRoot(root: string, relative: string): string {
  if (relative.startsWith("/")) return relative;
  return `${root.replace(/\/$/, "")}/${relative}`;
}

export function useWorkspaceEditHost({
  projectId,
  featureId,
  workspaceRoot,
}: Args): WorkspaceEditHost {
  const saveOpenFile = useCallback(
    async (uri: string): Promise<void> => {
      const abs = fileUriToPath(uri);
      if (!abs || !workspaceRoot) return;
      const feature = useEditorStore.getState().features[featureId];
      if (!feature) return;
      // Only a modified view owns a write. Inactive clean tabs may be unmounted.
      for (const [paneId, pane] of Object.entries(feature.panes)) {
        for (const tab of pane.tabs) {
          if (tab.isDirty && joinRoot(workspaceRoot, tab.filePath) === abs) {
            await saveFile({ featureId, paneId, filePath: tab.filePath });
          }
        }
      }
    },
    [featureId, workspaceRoot],
  );

  const assertInsideWorkspace = useCallback(
    (absPath: string): void => {
      if (!workspaceRoot) {
        throw new Error("Workspace root unavailable for workspace edit");
      }
      const relative = relativeToProject(absPath, workspaceRoot);
      if (relative === null || relative.length === 0) {
        throw new Error(`Refused to edit file outside workspace: ${absPath}`);
      }
    },
    [workspaceRoot],
  );

  const readFileText = useCallback(
    async (absPath: string) => {
      assertInsideWorkspace(absPath);
      const response = await readFile({
        project_id: projectId,
        feature_id: featureId,
        file_path: absPath,
      });
      if (response.origin && response.origin !== "workspace") {
        throw new Error(`Refused to edit file outside workspace: ${absPath}`);
      }
      return response;
    },
    [assertInsideWorkspace, projectId, featureId],
  );

  const writeFileText = useCallback(
    async (absPath: string, content: string, revision: string): Promise<void> => {
      assertInsideWorkspace(absPath);
      await writeFile({
        project_id: projectId,
        feature_id: featureId,
        file_path: absPath,
        content,
        expected_revision: revision,
      });
    },
    [assertInsideWorkspace, projectId, featureId],
  );

  return useMemo<WorkspaceEditHost>(
    () => ({ scope: { projectId, featureId }, saveOpenFile, readFileText, writeFileText }),
    [projectId, featureId, saveOpenFile, readFileText, writeFileText],
  );
}
