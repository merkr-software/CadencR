import { memo, useCallback } from "react";
import {
  AlertCircleIcon,
  ExternalLinkIcon,
  FileIcon,
  FolderIcon,
  FolderOpenIcon,
} from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { revealAbsolutePath } from "@/hooks/useFileTreeMutations";
import {
  apiErrorCode,
  apiErrorDetailString,
  apiErrorMessage,
  EDITOR_BINARY_FILE,
  EDITOR_NON_UTF8_FILE,
  EDITOR_PATH_IS_DIRECTORY,
  stripElectronIpcPrefix,
} from "@/lib/api-errors";
import { desktopBridge, isDesktopShell } from "@/lib/desktop-bridge";
import { translateUi, useUiTranslation } from "@/lib/i18n/ui";
import { pathToFileUri } from "@/lib/lsp/file-uri";
import { isOpenableLocalFile } from "@/shared/openable-local-file";

interface EditorFileErrorStateProps {
  filePath: string;
  error: unknown;
}

async function openInDefaultApp(resolvedPath: string): Promise<void> {
  const fallback = translateUi(
    "workspace.editor.fileErrorState.openDefaultFailed",
    "Could not open in default application",
  );
  try {
    // Encode as a `file://` URI so filenames containing `#`, `?`, or `%` are
    // not split or mis-decoded by Electron main's URL parser.
    await desktopBridge.openExternalLink(pathToFileUri(resolvedPath));
  } catch (err) {
    toast.error(stripElectronIpcPrefix(apiErrorMessage(err, fallback)) || fallback);
  }
}

/**
 * Structured error surface when a file cannot open in CodeMirror (directory,
 * binary archive, non-UTF-8 file, broken symlink, or missing path). Surfaces
 * desktop actions like Reveal in File Manager / Open with default app whenever
 * the backend supplies a concrete `resolved_path`.
 */
export const EditorFileErrorState = memo(function EditorFileErrorState({
  filePath,
  error,
}: EditorFileErrorStateProps) {
  const { t } = useUiTranslation();
  const code = apiErrorCode(error);
  const resolvedPath = apiErrorDetailString(error, "resolved_path");
  const isDirectory = code === EDITOR_PATH_IS_DIRECTORY;
  const isBinary = code === EDITOR_BINARY_FILE;
  const isNonUtf8 = code === EDITOR_NON_UTF8_FILE;
  const isUnsupportedText = isDirectory || isBinary || isNonUtf8;
  const displayPath = resolvedPath ?? filePath;
  const showDesktopActions = isDesktopShell() && resolvedPath !== null;
  const canOpenInDefaultApp =
    (isBinary || isNonUtf8) && resolvedPath !== null && isOpenableLocalFile(resolvedPath);

  const handleReveal = useCallback(() => {
    if (resolvedPath) void revealAbsolutePath(resolvedPath);
  }, [resolvedPath]);

  const handleOpenExternal = useCallback(() => {
    if (resolvedPath) void openInDefaultApp(resolvedPath);
  }, [resolvedPath]);

  const message = isDirectory
    ? t(
        "workspace.editor.fileErrorState.isDirectory",
        "This path points to a folder and cannot be opened in the text editor.",
      )
    : isBinary
      ? t(
          "workspace.editor.fileErrorState.isBinary",
          "This binary file cannot be opened in the text editor.",
        )
      : apiErrorMessage(
          error,
          t("workspace.editor.codeMirrorEditor.loadFailed", "Failed to load file"),
        );

  const Icon = isDirectory ? FolderIcon : isBinary || isNonUtf8 ? FileIcon : AlertCircleIcon;

  return (
    <div className="flex h-full min-w-0 flex-col items-center justify-center gap-3 overflow-y-auto bg-background px-6 py-4 text-center">
      <Icon
        className={isUnsupportedText ? "size-7 text-muted-foreground" : "size-7 text-destructive"}
      />
      <p
        className={
          isUnsupportedText
            ? "w-full max-w-md [overflow-wrap:anywhere] text-sm text-foreground"
            : "w-full max-w-md [overflow-wrap:anywhere] text-sm text-destructive"
        }
      >
        {message}
      </p>
      {displayPath && (
        <p
          className="w-full max-w-lg truncate font-mono text-xs text-muted-foreground"
          title={displayPath}
        >
          {displayPath}
        </p>
      )}
      {showDesktopActions && (
        <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
          <Button variant="outline" size="sm" className="gap-1.5" onClick={handleReveal}>
            <FolderOpenIcon className="size-3.5" />
            {t("workspace.editor.editorSubTabs.revealInFileManager", "Reveal in File Manager")}
          </Button>
          {canOpenInDefaultApp && (
            <Button variant="outline" size="sm" className="gap-1.5" onClick={handleOpenExternal}>
              <ExternalLinkIcon className="size-3.5" />
              {t("workspace.editor.fileErrorState.openWithDefaultApp", "Open with default app")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
});
