import { useUiTranslation, UiTrans, type UiTranslator } from "@/lib/i18n/ui";
import type { ReactNode } from "react";
import { useWorkspaceActivity } from "@/components/workspace-pool/workspace-activity";
import { requestCodeMirrorFocus } from "@/lib/editors/code-mirror-focus";
import { ClipboardCopyIcon, EyeIcon, PanelRightCloseIcon, X } from "lucide-react";
import { useScopedGlobalShortcutById } from "@/hooks/useShortcut";
import { cn } from "@/lib/utils";
import { DocTab } from "@/components/view-tabs/DocTab";
import { ViewTabList } from "@/components/view-tabs/ViewTabList";
import { VIEW_ROW_CLASS } from "@/components/view-tabs/view-tab-classes";
import { OpenFilesMenu } from "./OpenFilesMenu";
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
  /** First in the row: the file tree's toggle. */
  leading?: ReactNode;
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
  return { ...close, activeFilePath, reveal, setActiveFile, tabs };
}

type EditorSubTabsController = ReturnType<typeof useEditorSubTabsController>;

/**
 * The files open in a pane of the editor, on the row its view opens with. A
 * pane with nothing open shows no row, unless the row holds the tree's toggle.
 */
export default function EditorSubTabs({ leading, ...props }: EditorSubTabsProps) {
  const { t } = useUiTranslation();
  const controller = useEditorSubTabsController(props);
  const { activeFilePath, tabs } = controller;
  if (!tabs.length && !leading) return null;
  return (
    <>
      <div className={cn("gap-1", VIEW_ROW_CLASS)}>
        {leading}
        <ViewTabList
          label={t("workspace.editor.editorSubTabs.openFiles", "Open files")}
          activeKey={activeFilePath}
          count={tabs.length}
          className="flex-1"
        >
          {tabs.map((tab) => (
            <EditorSubTab key={tab.filePath} tab={tab} controller={controller} {...props} />
          ))}
        </ViewTabList>
        {tabs.length > 1 && (
          <OpenFilesMenu
            tabs={tabs}
            activeFilePath={activeFilePath}
            nameOf={(tab) => shownTabName(tab, t)}
            onSelect={(path) => controller.setActiveFile(props.featureId, props.paneId, path)}
          />
        )}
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
  const name = shownTabName(tab, t);
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <DocTab
          data-editor-file-tab
          label={name}
          title={isUntitledPath(tab.filePath) ? name : tab.filePath}
          icon={<FileSymbolIcon fileName={tab.fileName} className="flex shrink-0 items-center" />}
          active={controller.activeFilePath === tab.filePath}
          dirty={tab.isDirty}
          closeLabel={t("workspace.editor.editorSubTabs.closeNamedTab", "Close {{name}}", { name })}
          onSelect={() => controller.setActiveFile(featureId, paneId, tab.filePath)}
          onClose={() => controller.requestClose(tab.filePath)}
        />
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

/** HTML folds a newline in a name into a space: show it the way git prints it. */
function shownTabName(tab: EditorTab, t: UiTranslator): string {
  return displayGitTreePath(tabDisplayName(tab, t));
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
