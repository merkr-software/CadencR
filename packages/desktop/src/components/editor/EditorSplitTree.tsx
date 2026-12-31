import { type EditorSplitNode } from "@/stores/editor-store";
import { useEditorStore } from "@/stores/editor-store";
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from "@/components/ui/resizable";
import { cn } from "@/lib/utils";
import EditorPane from "./EditorPane";
import type { ReactNode } from "react";
import type { EditorView } from "@codemirror/view";

interface EditorSplitTreeProps {
  node: EditorSplitNode;
  featureId: number;
  projectId: number;
  /** The file tree's toggle: goes in the row of the top left pane. */
  leading?: ReactNode;
  /** The only pane's files are listed above the tree and the code: not here. */
  hidesTabs?: boolean;
  onEditorViewChange?: (paneId: string, view: EditorView | null) => void;
}

export default function EditorSplitTree({
  node,
  featureId,
  projectId,
  leading,
  hidesTabs = false,
  onEditorViewChange,
}: EditorSplitTreeProps) {
  const activePaneId = useEditorStore((s) => s.features[featureId]?.activePaneId);

  if (node.type === "leaf") {
    return (
      <LeafPane
        nodeId={node.id}
        featureId={featureId}
        projectId={projectId}
        isActive={node.id === activePaneId}
        leading={leading}
        hidesTabs={hidesTabs}
        onEditorViewChange={onEditorViewChange}
      />
    );
  }

  const orientation = node.orientation === "horizontal" ? "horizontal" : "vertical";

  return (
    <ResizablePanelGroup orientation={orientation} className="h-full">
      <ResizablePanel defaultSize="50%">
        <EditorSplitTree
          node={node.children[0]}
          featureId={featureId}
          projectId={projectId}
          leading={leading}
          onEditorViewChange={onEditorViewChange}
        />
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel defaultSize="50%">
        <EditorSplitTree
          node={node.children[1]}
          featureId={featureId}
          projectId={projectId}
          onEditorViewChange={onEditorViewChange}
        />
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

interface LeafPaneProps extends Omit<EditorSplitTreeProps, "node"> {
  nodeId: string;
  isActive: boolean;
}

function LeafPane({
  nodeId,
  featureId,
  projectId,
  isActive,
  leading,
  hidesTabs,
  onEditorViewChange,
}: LeafPaneProps) {
  const hasActiveFile = useEditorStore((s) =>
    Boolean(s.features[featureId]?.panes[nodeId]?.activeFilePath),
  );
  return (
    <div
      data-editor-split-idle={!isActive || undefined}
      className={cn(
        "flex h-full flex-col",
        // Alone, the pane is the editor: its tab already says where the keyboard is.
        isActive && hasActiveFile && !hidesTabs && "ring-1 ring-primary/30 ring-inset",
      )}
    >
      <EditorPane
        featureId={featureId}
        paneId={nodeId}
        projectId={projectId}
        isActive={isActive}
        leading={leading}
        hidesTabs={hidesTabs}
        onEditorViewChange={onEditorViewChange}
      />
    </div>
  );
}
