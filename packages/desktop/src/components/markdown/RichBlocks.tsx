import { useEffect, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { TableIcon } from "lucide-react";
import { CodeBlockShell } from "@/components/CodeBlockShell";
import { HighlightedCode } from "@/components/markdown/HighlightedCode";
import { useOpenDiffInEditor } from "@/components/diff/OpenDiffInEditorContext";
import { useLinkRouting } from "@/components/links/LinkRoutingContext";
import { RichExpandButton, RichPreviewFade } from "@/components/markdown/RichPreview";
import { CODE_BLOCK_BODY_CLASS } from "@/components/markdown/shared/classes";
import { ScrollingTable } from "@/components/markdown/shared/prose";
import { useContentOverflow } from "@/hooks/useContentOverflow";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import {
  openRichViewer,
  refreshRichViewer,
  type RichViewerContent,
} from "@/stores/rich-viewer-store";

/**
 * Opens `viewer` in the root viewer (`RichContentViewerHost`) with the
 * message's link actions, and keeps it current while the block streams and
 * the viewer it opened is still on screen.
 */
function useRichViewerOpener(viewer: RichViewerContent): () => void {
  const [owner] = useState(() => ({}));
  const routing = useLinkRouting();
  const openInEditor = useOpenDiffInEditor();
  useEffect(() => refreshRichViewer(owner, viewer), [owner, viewer]);
  return () => openRichViewer(owner, viewer, { routing, openInEditor });
}

/**
 * A message's table: scrolls sideways in its own box on the desktop layout;
 * on the phone layout one wider than the column is a clipped preview with
 * Expand (`RichPreview.tsx`), and one that fits renders as it is.
 */
export function MarkdownTable({ children }: { children?: ReactNode }): ReactElement {
  if (useIsMobile()) return <PhoneMarkdownTable>{children}</PhoneMarkdownTable>;
  return <ScrollingTable>{children}</ScrollingTable>;
}

function PhoneMarkdownTable({ children }: { children?: ReactNode }): ReactElement {
  const { t } = useUiTranslation();
  const { ref, wide, tall } = useContentOverflow(true);
  const tableTitle = t("markdown.richBlocks.table", "Table");
  const viewer = useMemo<RichViewerContent>(
    () => ({
      kind: "table",
      title: tableTitle,
      content: (
        <table className="min-w-full border-collapse text-xs [&_td]:min-w-40 [&_th]:min-w-40">
          {children}
        </table>
      ),
    }),
    [children, tableTitle],
  );
  const openViewer = useRichViewerOpener(viewer);
  return (
    <div
      data-rich-table={wide ? "preview" : "inline"}
      className={cn("my-2", wide && "overflow-hidden rounded-md border border-border bg-muted/50")}
    >
      {wide && (
        <div className="flex h-11 items-center gap-1.5 border-b border-border bg-muted pl-3 text-xs text-muted-foreground">
          <TableIcon className="size-3" aria-hidden />
          <span className="flex-1">{tableTitle}</span>
          <RichExpandButton
            label={t("markdown.richBlocks.expandTable", "Expand table")}
            onClick={openViewer}
          />
        </div>
      )}
      <div className="relative">
        <div ref={ref} className={cn("overflow-hidden", wide && "max-h-60")}>
          <table className="min-w-full border-collapse text-xs">{children}</table>
        </div>
        {wide && <RichPreviewFade wide tall={tall} />}
      </div>
    </div>
  );
}

interface MarkdownCodeBlockProps {
  language: string;
  /** Language passed to the syntax highlighter (may differ for diagram fences). */
  highlightLanguage?: string;
  code: string;
  /** Raw children shown before the lazy highlighter loads or when the language is unknown. */
  fallback?: ReactNode;
  cacheHighlights?: boolean;
  showTerminalButton: boolean;
  onSendToTerminal?: (command: string) => void;
}

/**
 * A fenced code block under the large-block threshold. Desktop: a box that
 * scrolls sideways. Phone: one that fits renders the same, without the inner
 * scroll; a wider one is a clipped preview with Expand in its header.
 */
export function MarkdownCodeBlock(props: MarkdownCodeBlockProps): ReactElement {
  const phone = useIsMobile();
  if (phone) return <PhoneMarkdownCodeBlock {...props} />;
  const {
    language,
    highlightLanguage = language,
    code,
    fallback,
    cacheHighlights = true,
    showTerminalButton,
    onSendToTerminal,
  } = props;
  return (
    <CodeBlockShell
      language={language}
      code={code}
      showTerminalButton={showTerminalButton}
      onSendToTerminal={onSendToTerminal}
    >
      <pre className={CODE_BLOCK_BODY_CLASS}>
        <HighlightedCode
          language={highlightLanguage}
          code={code}
          cache={cacheHighlights}
          fallback={fallback}
        />
      </pre>
    </CodeBlockShell>
  );
}

function PhoneMarkdownCodeBlock({
  language,
  highlightLanguage = language,
  code,
  fallback,
  cacheHighlights = true,
  showTerminalButton,
  onSendToTerminal,
}: MarkdownCodeBlockProps): ReactElement {
  const { t } = useUiTranslation();
  const { ref, wide, tall } = useContentOverflow(true);
  const viewer = useMemo<RichViewerContent>(
    () => ({
      kind: "code",
      title: language,
      code,
      content: (
        <pre className="font-mono text-xs leading-relaxed">
          <HighlightedCode
            language={highlightLanguage}
            code={code}
            cache={cacheHighlights}
            fallback={fallback}
          />
        </pre>
      ),
    }),
    [cacheHighlights, code, fallback, highlightLanguage, language],
  );
  const openViewer = useRichViewerOpener(viewer);
  return (
    <CodeBlockShell
      language={language}
      code={code}
      showTerminalButton={showTerminalButton}
      onSendToTerminal={onSendToTerminal}
      leadingActions={
        wide ? (
          <RichExpandButton
            label={t("markdown.richBlocks.expandCode", "Expand {{language}} code", { language })}
            onClick={openViewer}
          />
        ) : undefined
      }
    >
      <div className="relative" data-rich-code={wide ? "preview" : "inline"}>
        <pre
          ref={ref}
          className={cn("overflow-hidden p-3 text-xs leading-relaxed", wide && "max-h-60")}
        >
          {/* A block as wide as its longest line (never narrower than the
              box): the overflow watch sees it grow when a streamed line only
              gets longer, which an inline `<code>` would not report. */}
          <HighlightedCode
            language={highlightLanguage}
            code={code}
            cache={cacheHighlights}
            fallback={fallback}
            className="block w-max min-w-full"
          />
        </pre>
        {wide && <RichPreviewFade wide tall={tall} />}
      </div>
    </CodeBlockShell>
  );
}
