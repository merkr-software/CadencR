import { useEffect } from "react";
import { isFreshRequest, takeDiffFile, useDiffFileRequestStore } from "@/stores/view-request-store";
import type { DiffMode } from "./useDiffData";
import type { DiffViewerNavigationState } from "./useDiffViewerNavigation";

/**
 * Selects and opens the file another tab asked this diff for
 * (`requestDiffFile`); `null` for a diff no other tab asks in.
 */
export function useDiffFileRequest(
  featureId: number,
  mode: DiffMode | null,
  fileNames: readonly string[],
  navigation: DiffViewerNavigationState,
): void {
  const view = mode && (mode === "branch" ? "vs-target" : "uncommitted");
  const request = useDiffFileRequestStore(({ request: asked }) =>
    asked?.featureId === featureId && asked.view === view ? asked : null,
  );
  const selectPath = navigation.tree.navigation.selectPath;
  const revealFile = navigation.revealFile;
  useEffect(() => {
    if (!request) return;
    const fresh = isFreshRequest(request);
    // Not listed yet: the diff is still loading.
    if (fresh && !fileNames.includes(request.file)) return;
    takeDiffFile(request);
    if (!fresh) return;
    selectPath(request.file);
    revealFile(request.file);
  }, [fileNames, request, revealFile, selectPath]);
}
