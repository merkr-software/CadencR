import { useUiTranslation } from "@/lib/i18n/ui";
/**
 * Dispatch surface for the in-editor "Preview" toggle. Given the
 * current buffer content + the file's `PreviewKind`, renders the
 * matching preview (Markdown, HTML iframe, sandboxed HTML/SVG iframe, or the
 * CSV / TSV table).
 *
 * Lazy-loaded by `CodeMirrorEditor` so the Markdown bundle only
 * downloads when a preview is actually opened. HTML and SVG previews
 * are tiny iframe renderers, so they don't need their own lazy chunks.
 */
import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { CsvTable } from "@/components/document-preview/csv/CsvTable";
import {
  OpenDiffInEditorProvider,
  useOpenDiffInEditor,
  useRevealFileInFileManager,
} from "@/components/diff/OpenDiffInEditorContext";
import { getFileName, type PreviewKind } from "@/lib/file-language";
import { isAbsolutePath, normalizePosixPath } from "@/lib/relative-path";
import { Markdown } from "@/components/Markdown";
import { MarkdownImageProvider } from "@/components/markdown-image";
import { CheckerboardBackdrop } from "./CheckerboardBackdrop";
import { PreviewImageProvider, PreviewMarkdownImage } from "./PreviewMarkdownImage";
import { buildHtmlPreviewDocument, buildSvgPreviewDocument } from "./editor-preview-document";
import { previewCloseKey } from "./preview-shortcut";

interface EditorPreviewSurfaceProps {
  kind: PreviewKind;
  content: string;
  /** Path of the previewed file (workspace-relative for workspace files, or
   * canonical absolute for external/main-repo files). Doubles as the Markdown
   * renderer's cache key and the base directory for resolving local links/images. */
  filePath: string;
  projectId: number;
  featureId: number;
}

function parentDirectoryOf(filePath: string): string {
  const slash = filePath.lastIndexOf("/");
  if (slash === -1) return "";
  return slash === 0 ? "/" : filePath.slice(0, slash);
}

function MarkdownEditorPreview({
  content,
  filePath,
  projectId,
  featureId,
}: Omit<EditorPreviewSurfaceProps, "kind">) {
  const parentOpenInEditor = useOpenDiffInEditor();
  const parentRevealInFileManager = useRevealFileInFileManager();
  const baseDir = parentDirectoryOf(filePath);
  const imageContext = useMemo(
    () => ({ projectId, featureId, baseDir }),
    [baseDir, projectId, featureId],
  );
  // Resolve relative `./` and `../` links (and sibling links in external files)
  // against the previewed Markdown file's folder while keeping repo-relative
  // links in workspace docs anchored to the project root.
  const openMarkdownLink = useCallback(
    (targetPath: string, line?: number, column?: number) => {
      if (!parentOpenInEditor) return;
      parentOpenInEditor(resolveMarkdownLinkPath(baseDir, targetPath), line, column);
    },
    [baseDir, parentOpenInEditor],
  );
  const revealMarkdownLink = useCallback(
    (targetPath: string) => {
      if (!parentRevealInFileManager) return;
      parentRevealInFileManager(resolveMarkdownLinkPath(baseDir, targetPath));
    },
    [baseDir, parentRevealInFileManager],
  );

  return (
    <div className="flex-1 overflow-auto bg-background" data-rich-copy="true">
      <div className="max-w-3xl mx-auto px-6 py-4">
        <PreviewImageProvider value={imageContext}>
          <MarkdownImageProvider value={PreviewMarkdownImage}>
            {parentOpenInEditor ? (
              <OpenDiffInEditorProvider
                onOpenFileInEditor={openMarkdownLink}
                onRevealFileInFileManager={
                  parentRevealInFileManager ? revealMarkdownLink : undefined
                }
              >
                <Markdown content={content} cacheKey={filePath} />
              </OpenDiffInEditorProvider>
            ) : (
              <Markdown content={content} cacheKey={filePath} />
            )}
          </MarkdownImageProvider>
        </PreviewImageProvider>
      </div>
    </div>
  );
}

function IframePreview({ kind, content }: { kind: "html" | "svg"; content: string }) {
  const { t } = useUiTranslation();
  const previewFrameRef = useRef<HTMLIFrameElement | null>(null);
  const srcDoc = useMemo(
    () => (kind === "html" ? buildHtmlPreviewDocument(content) : buildSvgPreviewDocument(content)),
    [content, kind],
  );

  useEffect(() => {
    function handleMessage(event: MessageEvent<unknown>): void {
      if (event.source !== previewFrameRef.current?.contentWindow) return;
      const closeKey = previewCloseKey(event.data);
      if (!closeKey) return;
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          ...closeKey,
          bubbles: true,
          cancelable: true,
        }),
      );
    }

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, []);

  if (kind === "html") {
    return (
      <div className="flex-1 overflow-hidden bg-background">
        {/* `allow-scripts` lets inline JS run, still isolates from same-origin. */}
        <iframe
          ref={previewFrameRef}
          title={t("workspace.editor.editorPreviewSurface.htmlPreview", "HTML preview")}
          srcDoc={srcDoc}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          className="w-full h-full border-0 bg-background"
        />
      </div>
    );
  }
  return (
    <div className="flex-1 overflow-hidden">
      <CheckerboardBackdrop>
        {/* Match HTML preview isolation while keeping the checkerboard visible behind transparent SVGs. */}
        <iframe
          ref={previewFrameRef}
          title={t("workspace.editor.editorPreviewSurface.svgPreview", "SVG preview")}
          srcDoc={srcDoc}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          className="h-full w-full border-0 bg-transparent"
        />
      </CheckerboardBackdrop>
    </div>
  );
}

export const EditorPreviewSurface = memo(function EditorPreviewSurface({
  kind,
  content,
  filePath,
  projectId,
  featureId,
}: EditorPreviewSurfaceProps) {
  switch (kind) {
    case "markdown":
      return (
        <MarkdownEditorPreview
          content={content}
          filePath={filePath}
          projectId={projectId}
          featureId={featureId}
        />
      );
    case "html":
    case "svg":
      return <IframePreview kind={kind} content={content} />;
    case "csv":
      return (
        <div className="flex min-h-0 flex-1 flex-col">
          <CsvTable source={content} fileName={getFileName(filePath)} />
        </div>
      );
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
});

/** Resolve relative links inside a Markdown preview against its folder. */
export function resolveMarkdownLinkPath(baseDir: string, targetPath: string): string {
  if (!baseDir) return targetPath;
  const isExternalBase = baseDir.startsWith("/");
  const isTargetAbsolute = isAbsolutePath(targetPath) || targetPath.startsWith("~/");
  const isExplicitRelative = targetPath.startsWith("./") || targetPath.startsWith("../");
  if (!isExplicitRelative && !(isExternalBase && !isTargetAbsolute)) {
    return targetPath;
  }
  return normalizePosixPath(baseDir, targetPath, isExternalBase) ?? targetPath;
}
