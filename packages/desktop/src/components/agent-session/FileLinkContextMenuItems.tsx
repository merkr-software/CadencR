import type { ReactElement } from "react";
import { ContextMenuActionItem } from "@/components/ContextMenuActionItem";
import {
  useOpenDiffInEditor,
  useRevealFileInFileManager,
} from "@/components/diff/OpenDiffInEditorContext";
import { fileLinkActions, type FileLinkTarget } from "@/components/markdown/file-link-target";
import { FileLinkPathPreview } from "@/components/markdown/FileLinkPathPreview";
import { formatFileLocation } from "@/components/prompt-editor/file-reference";
import { ContextMenuGroup, ContextMenuSeparator } from "@/components/ui/context-menu";
import { useUiTranslation } from "@/lib/i18n/ui";

/**
 * The head of the transcript's right-click menu when it opens on a file link:
 * the path the label hides, then Copy and Open. The message's own actions
 * follow below the separator.
 */
export function FileLinkContextMenuItems({ target }: { target: FileLinkTarget }): ReactElement {
  const { t } = useUiTranslation();
  const openInEditor = useOpenDiffInEditor();
  const revealInFileManager = useRevealFileInFileManager();
  const location = formatFileLocation(target);
  const openFile = openInEditor
    ? (file: FileLinkTarget) => openInEditor(file.path, file.line, file.col)
    : null;
  const revealFile = revealInFileManager
    ? (file: FileLinkTarget) => revealInFileManager(file.path)
    : null;
  return (
    <>
      <ContextMenuGroup
        aria-label={`${t("conversation.stream.fileLinkMenu.title", "File")}: ${location}`}
        className="max-w-[min(28rem,calc(100vw-2rem))]"
      >
        <FileLinkPathPreview path={location} className="m-1 mb-1.5" />
        {fileLinkActions(target, openFile, revealFile).map(({ id, icon, label, run }) => (
          <ContextMenuActionItem key={id} icon={icon} onSelect={run}>
            {label}
          </ContextMenuActionItem>
        ))}
      </ContextMenuGroup>
      <ContextMenuSeparator />
    </>
  );
}
