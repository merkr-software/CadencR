import { useCallback } from "react";

import { useFeatureLayoutContext } from "@/components/feature-layout/FeatureLayoutContext";
import { revealEditorBeside } from "@/components/WebSocketSessionFeatureBlockLocalHooks";
import { useOpenEditorFile } from "@/hooks/useOpenEditorFile";
import type { BrowserSourceLocation } from "@/shared/browser-source";

/** Opens the file of a page element beside the page, where the layout allows it. */
export function useOpenElementSource(featureId: number): (location: BrowserSourceLocation) => void {
  const openEditorFile = useOpenEditorFile(featureId);
  const layoutFeatureId = useFeatureLayoutContext()?.featureId ?? featureId;
  return useCallback(
    ({ path, line, column }) =>
      openEditorFile(path, line ?? undefined, column ?? undefined, () =>
        revealEditorBeside("browser", featureId, layoutFeatureId),
      ),
    [featureId, layoutFeatureId, openEditorFile],
  );
}
