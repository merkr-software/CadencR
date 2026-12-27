import { useUiTranslation, UiTrans, type UiTranslator } from "@/lib/i18n/ui";
import { useState } from "react";
import { useWorkspaceActivity } from "@/components/workspace-pool/workspace-activity";
import { requestCodeMirrorFocus } from "@/lib/editors/code-mirror-focus";
import { ClipboardCopyIcon, EyeIcon, PanelRightCloseIcon, X } from "lucide-react";
import { useScopedGlobalShortcutById } from "@/hooks/useShortcut";
import { cn } from "@/lib/utils";
import { copyFilePath } from "./copyFilePath";
import { FileSymbolIcon } from "./file-icons";
import { isUntitledPath, useEditorStore } from "@/stores/editor-store";
import { useEditorClose } from "./useEditorClose";
import { displayGitTreePath } from "@/lib/git-display-path";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { ContextMenuActionItem } from "@/components/ContextMenuActionItem";
import { useFileTreeMutations } from "@/hooks/useFileTreeMutations";
import { DEFAULT_ARTIFACT_TYPE, type EditorTab } from "@/stores/editor-store-types";

interface EditorSubTabsProps {
  featureId: number;
  paneId: string;
  projectId: number;
}

function useEditorSubTabShortcuts({
  activeFilePath,
  featureId,
  paneId,
  requestClose,
  setActiveFile,
  tabs,
}: {
  activeFilePath: string | null;
  featureId: number;
  paneId: string;
  requestClose: (filePath: string) => void;
  setActiveFile: ReturnType<typeof useEditorStore.getState>["setActiveFile"];
  tabs: EditorTab[];
}): void {
  const enabled = useEditorStore((state) => state.features[featureId]?.activePaneId === paneId);
  useScopedGlobalShortcutById(
    "editor-next-tab",
    (event) => {
      if (!tabs.length) return;
      event.preventDefault();
      const index = tabs.findIndex((tab) => tab.filePath === activeFilePath);
      const next = tabs[(index + 1) % tabs.length];
      if (next) setActiveFile(featureId, paneId, next.filePath);
    },
    "editor",
    { enabled },
  );
  useScopedGlobalShortcutById(
    "editor-prev-tab",
    (event) => {
      if (!tabs.length) return;
      event.preventDefault();
      const index = tabs.findIndex((tab) => tab.filePath === activeFilePath);
      const previous = tabs[(index - 1 + tabs.length) % tabs.length];
      if (previous) setActiveFile(featureId, paneId, previous.filePath);
    },
    "editor",
    { enabled },
  );
  useScopedGlobalShortcutById(
    "editor-close",
    (event) => {
      if (!activeFilePath) return;
      event.preventDefault();
      event.stopPropagation();
      requestClose(activeFilePath);
    },
    "editor",
    { enabled },
  );
}

function useEditorSubTabsController({ featureId, paneId, projectId }: EditorSubTabsProps) {
  const pane = useEditorStore((state) => state.features[featureId]?.panes[paneId]);
  const setActiveFile = useEditorStore((state) => state.setActiveFile);
  const close = useEditorClose(featureId, paneId);
  const { reveal } = useFileTreeMutations(projectId, featureId);
  const [hoveredClose, setHoveredClose] = useState<string | null>(null);
  const tabs = pane?.tabs ?? [];
  const activeFilePath = pane?.activeFilePath ?? null;
  useEditorSubTabShortcuts({
    activeFilePath,
    featureId,
    paneId,
    requestClose: close.requestClose,
    setActiveFile,
    tabs,
  });
  return { ...close, activeFilePath, hoveredClose, reveal, setActiveFile, setHoveredClose, tabs };
}

type EditorSubTabsController = ReturnType<typeof useEditorSubTabsController>;

export default function EditorSubTabs(props: EditorSubTabsProps) {
  const controller = useEditorSubTabsController(props);
  if (!controller.tabs.length) return null;
  return (
    <>
      <div className="flex items-center border-b border-border bg-card overflow-x-auto shrink-0 flex-nowrap">
        {controller.tabs.map((tab) => (
          <EditorSubTab key={tab.filePath} tab={tab} controller={controller} {...props} />
        ))}
      </div>
      <UnsavedChangesDialog featureId={props.featureId} controller={controller} />
    </>
  );
}

function EditorSubTab({
  controller,
  featureId,
  paneId,
  tab,
}: Pick<EditorSubTabsProps, "featureId" | "paneId"> & {
  controller: EditorSubTabsController;
  tab: EditorTab;
}) {
  const { t } = useUiTranslation();
  const isActive = controller.activeFilePath === tab.filePath;
  const showClose = !tab.isDirty || controller.hoveredClose === tab.filePath;
  // HTML folds a newline in a name into a space: show it the way git prints it.
  const shownName = displayGitTreePath(tabDisplayName(tab, t));
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          type="button"
          title={isUntitledPath(tab.filePath) ? shownName : tab.filePath}
          className={cn(
            "flex items-center gap-1.5 px-3 py-1.5 text-sm border-r border-border border-b-2 border-b-transparent whitespace-nowrap shrink-0 hover:bg-accent transition-colors",
            isActive ? "bg-background text-foreground border-b-primary" : "text-muted-foreground",
          )}
          data-editor-file-tab
          onClick={() => controller.setActiveFile(featureId, paneId, tab.filePath)}
        >
          <FileSymbolIcon fileName={tab.fileName} className="shrink-0 flex items-center" />
          <span>{shownName}</span>
          <span
            role="button"
            aria-label={t("workspace.editor.editorSubTabs.closeNamedTab", "Close {{name}}", {
              name: shownName,
            })}
            tabIndex={0}
            className="ml-0.5 rounded hover:bg-muted p-0.5 flex items-center justify-center w-4 h-4"
            onMouseEnter={() => controller.setHoveredClose(tab.filePath)}
            onMouseLeave={() => controller.setHoveredClose(null)}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              controller.requestClose(tab.filePath);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              event.stopPropagation();
              controller.requestClose(tab.filePath);
            }}
          >
            {/* Hover swaps these icons. A pressed node that leaves the DOM loses its click. */}
            {showClose ? (
              <X className="w-3 h-3 pointer-events-none" />
            ) : (
              <span className="w-1.5 h-1.5 rounded-full bg-primary block pointer-events-none" />
            )}
          </span>
        </button>
      </ContextMenuTrigger>
      <EditorSubTabMenu controller={controller} tab={tab} />
    </ContextMenu>
  );
}

function EditorSubTabMenu({
  controller,
  tab,
}: {
  controller: EditorSubTabsController;
  tab: EditorTab;
}) {
  const { t } = useUiTranslation();
  return (
    <ContextMenuContent>
      <ContextMenuActionItem icon={X} onSelect={() => controller.requestClose(tab.filePath)}>
        {t("workspace.editor.editorSubTabs.close", "Close")}
      </ContextMenuActionItem>
      <ContextMenuActionItem
        icon={PanelRightCloseIcon}
        onSelect={() => controller.closeMany((path) => path !== tab.filePath)}
      >
        {t("workspace.editor.editorSubTabs.closeOthers", "Close Others")}
      </ContextMenuActionItem>
      <ContextMenuActionItem
        icon={PanelRightCloseIcon}
        onSelect={() => {
          const index = controller.tabs.findIndex(
            (candidate) => candidate.filePath === tab.filePath,
          );
          if (index >= 0) controller.closeMany((_, position) => position > index);
        }}
      >
        {t("workspace.editor.editorSubTabs.closeToTheRight", "Close to the Right")}
      </ContextMenuActionItem>
      <ContextMenuActionItem icon={X} onSelect={() => controller.closeMany(() => true)}>
        {t("workspace.editor.editorSubTabs.closeAll", "Close All")}
      </ContextMenuActionItem>
      <ContextMenuSeparator />
      <ContextMenuActionItem
        icon={ClipboardCopyIcon}
        shortcutId="editor-copy-path"
        onSelect={() => copyFilePath(tab.filePath)}
      >
        {t("workspace.editor.editorSubTabs.copyPath", "Copy Path")}
      </ContextMenuActionItem>
      <ContextMenuActionItem icon={EyeIcon} onSelect={() => void controller.reveal(tab.filePath)}>
        {t("workspace.editor.editorSubTabs.revealInFileManager", "Reveal in File Manager")}
      </ContextMenuActionItem>
    </ContextMenuContent>
  );
}

function UnsavedChangesDialog({
  controller,
  featureId,
}: {
  controller: EditorSubTabsController;
  featureId: number;
}) {
  const activity = useWorkspaceActivity();
  const { t } = useUiTranslation();
  return (
    <Dialog
      open={controller.pendingClose !== null}
      onOpenChange={(open) => {
        if (!open) controller.cancel();
      }}
    >
      <DialogContent
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          // The trigger may have disappeared. Only reclaim unassigned focus.
          event.preventDefault();
          requestCodeMirrorFocus(
            featureId,
            () => activity.isActive() && document.activeElement === document.body,
          );
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t("workspace.editor.editorSubTabs.unsavedChanges", "Unsaved Changes")}
          </DialogTitle>
          <DialogDescription>
            <UiTrans
              i18nKey="workspace.editor.editorSubTabs.discardPrompt"
              defaults="You have unsaved changes in <file>{{name}}</file>. Discard changes?"
              values={{
                name: displayGitTreePath(
                  controller.pendingClose ? tabDisplayName(controller.pendingClose, t) : "",
                ),
              }}
              components={{ file: <strong /> }}
            />
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" disabled={controller.isSaving} onClick={controller.cancel}>
            {t("workspace.editor.editorSubTabs.cancel", "Cancel")}
          </Button>
          <Button
            variant="outline"
            disabled={
              controller.isSaving ||
              controller.tabs.some(
                (tab) =>
                  tab.buffer === controller.pendingClose?.buffer && Boolean(tab.pendingWrites),
              )
            }
            onClick={controller.handleDiscard}
          >
            {t("workspace.editor.editorSubTabs.discard", "Discard")}
          </Button>
          <Button
            onClick={() => void controller.handleSaveAndClose()}
            disabled={controller.isSaving}
          >
            {controller.isSaving
              ? t("workspace.editor.editorSubTabs.saving", "Saving…")
              : t("workspace.editor.editorSubTabs.saveAndClose", "Save & Close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function tabDisplayName(tab: EditorTab, t: UiTranslator): string {
  if (tab.isArtifact && tab.artifactPhaseSlug) {
    return tab.artifactType && tab.artifactType !== DEFAULT_ARTIFACT_TYPE
      ? t("workspace.editor.artifact.typedTab", "{{phase}}/{{type}} (Artifact)", {
          phase: tab.artifactPhaseSlug,
          type: tab.artifactType,
        })
      : t("workspace.editor.artifact.tab", "{{phase}} (Artifact)", {
          phase: tab.artifactPhaseSlug,
        });
  }
  return isUntitledPath(tab.filePath) ? untitledTabName(tab, t) : tab.disambiguatedName;
}

function untitledTabName(tab: EditorTab, t: UiTranslator): string {
  if (isUntitledPath(tab.filePath)) {
    const bufferNumber = /^Untitled-(\d+)$/.exec(tab.fileName)?.[1];
    if (bufferNumber) {
      return t("workspace.editor.untitled.numberedTab", "Untitled-{{number}}", {
        number: bufferNumber,
      });
    }
  }
  return tab.fileName;
}
