import { createContext, useContext, type ReactElement, type ReactNode } from "react";

// A conflicted file drops into the resolver automatically on open (see
// `useAutoConflictResolution`), so opening a diff file needs no resolver flag.
export type OpenDiffInEditor = (filePath: string, lineNumber?: number, column?: number) => void;
export type RevealFileInFileManager = (filePath: string) => void;

const OpenDiffInEditorContext = createContext<OpenDiffInEditor | undefined>(undefined);
const RevealFileInFileManagerContext = createContext<RevealFileInFileManager | undefined>(
  undefined,
);

export function OpenDiffInEditorProvider({
  children,
  onOpenFileInEditor,
  onRevealFileInFileManager,
}: {
  children: ReactNode;
  onOpenFileInEditor: OpenDiffInEditor;
  onRevealFileInFileManager?: RevealFileInFileManager;
}): ReactElement {
  const inheritedReveal = useContext(RevealFileInFileManagerContext);
  const reveal = onRevealFileInFileManager ?? inheritedReveal;
  return (
    <RevealFileInFileManagerContext.Provider value={reveal}>
      <OpenDiffInEditorContext.Provider value={onOpenFileInEditor}>
        {children}
      </OpenDiffInEditorContext.Provider>
    </RevealFileInFileManagerContext.Provider>
  );
}

export function useOpenDiffInEditor(): OpenDiffInEditor | undefined {
  return useContext(OpenDiffInEditorContext);
}

export function useRevealFileInFileManager(): RevealFileInFileManager | undefined {
  return useContext(RevealFileInFileManagerContext);
}
