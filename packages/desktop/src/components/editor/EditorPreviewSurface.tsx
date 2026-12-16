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
import { useQueryClient } from "@tanstack/react-query";
import { getResolveEditorPathQueryKey, resolveEditorPath } from "@/api/generated";
import { CsvTable } from "@/components/document-preview/csv/CsvTable";
import {
  OpenDiffInEditorProvider,
  useOpenDiffInEditor,
  useRevealFileInFileManager,
} from "@/components/diff/OpenDiffInEditorContext";
import { getFileName, type PreviewKind } from "@/lib/file-language";
import { Markdown } from "@/components/Markdown";
import { MarkdownImageProvider } from "@/components/markdown-image";
import { CheckerboardBackdrop } from "./CheckerboardBackdrop";
import { PreviewImageProvider, PreviewMarkdownImage } from "./PreviewMarkdownImage";
import { buildHtmlPreviewDocument, buildSvgPreviewDocument } from "./editor-preview-document";
import {
  parentDirectoryOf,
  pickFirstExistingPreviewPath,
  resolvePreviewLocalPathCandidates,
} from "./preview-path-resolution";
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

function MarkdownEditorPreview({
  content,
  filePath,
  projectId,
  featureId,
}: Omit<EditorPreviewSurfaceProps, "kind">) {
  const queryClient = useQueryClient();
  const parentOpenInEditor = useOpenDiffInEditor();
  const parentRevealInFileManager = useRevealFileInFileManager();
  const baseDir = parentDirectoryOf(filePath);
  const imageContext = useMemo(
    () => ({ projectId, featureId, baseDir }),
    [baseDir, projectId, featureId],
  );
  // Share the image resolver: try file-relative first (GitHub standard, e.g.
  // `packages/desktop/README.md` -> `src/App.tsx`), then fall back to the
  // repo-relative path for agent-written links when the file-relative path 404s.
  const resolveLinkTarget = useCallback(
    async (targetPath: string): Promise<string> => {
      const candidates = resolvePreviewLocalPathCandidates(baseDir, targetPath);
      if (candidates.length === 0) return targetPath;
      const chosen = await pickFirstExistingPreviewPath(candidates, (candidate) => {
        const params = { project_id: projectId, feature_id: featureId, file_path: candidate };
        return queryClient.fetchQuery({
          queryKey: getResolveEditorPathQueryKey(params),
          queryFn: ({ signal }) => resolveEditorPath(params, signal),
          staleTime: 5_000,
        });
      });
      return chosen ?? targetPath;
    },
    [baseDir, featureId, projectId, queryClient],
  );
  const openMarkdownLink = useCallback(
    (targetPath: string, line?: number, column?: number) => {
      if (!parentOpenInEditor) return;
      const candidates = resolvePreviewLocalPathCandidates(baseDir, targetPath);
      if (candidates.length <= 1) {
        parentOpenInEditor(candidates[0] ?? targetPath, line, column);
        return;
      }
      void resolveLinkTarget(targetPath).then((resolved) => {
        parentOpenInEditor(resolved, line, column);
      });
    },
    [baseDir, parentOpenInEditor, resolveLinkTarget],
  );
  const revealMarkdownLink = useCallback(
    (targetPath: string) => {
      if (!parentRevealInFileManager) return;
      const candidates = resolvePreviewLocalPathCandidates(baseDir, targetPath);
      if (candidates.length <= 1) {
        parentRevealInFileManager(candidates[0] ?? targetPath);
        return;
      }
      void resolveLinkTarget(targetPath).then((resolved) => {
        parentRevealInFileManager(resolved);
      });
    },
    [baseDir, parentRevealInFileManager, resolveLinkTarget],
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
