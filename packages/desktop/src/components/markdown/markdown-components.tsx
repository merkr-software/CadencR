import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { lazy, Suspense, type ReactElement, type RefObject } from "react";
import type { Components } from "streamdown";
import { CodeBlockShell } from "@/components/CodeBlockShell";
import { MarkdownImg } from "@/components/markdown-image";
import { MarkdownLink } from "@/components/markdown/markdown-link";
import { parsePromptReferenceHref } from "@/components/markdown/prompt-reference-href";
import { PromptReferenceLink } from "@/components/markdown/PromptReferenceLink";
import { LargeCodeBlock, isLargeCodeBlock } from "@/components/markdown/LargeCodeBlock";
import { MarkdownCodeBlock, MarkdownTable } from "@/components/markdown/RichBlocks";
import { INLINE_CODE_CLASS } from "@/components/markdown/shared/classes";
import {
  extractText,
  fenceOf,
  isImageOnlyLabel,
  PROSE_COMPONENTS,
  type HastNode,
} from "@/components/markdown/shared/prose";
import { imageStanding } from "@/components/markdown/standalone-images";
import { HtmlVisual, loadHtmlVisual, once } from "@/components/visuals/visual-loaders";
import { INITIAL_HEIGHT } from "@/components/visuals/visual-frame-height";
import { rememberedHeight } from "@/lib/visuals/height-cache";
import { VISUAL_BLOCK_MARGIN, VisualLoading } from "@/components/visuals/VisualStatus";

const loadVegaLiteChart = once(() => import("@/components/visuals/VegaLiteChart"));
const loadGenerativeUi = once(() => import("@/components/generative-ui/GenerativeUiFence"));
const MermaidDiagram = lazy(() => import("@/components/MermaidDiagram"));
const VegaLiteChart = lazy(loadVegaLiteChart);
const GenerativeUiFence = lazy(loadGenerativeUi);

/**
 * Fences rendered as visuals once complete (the `/cadencr:visualize` skill
 * documents the last three). While streaming, a diagram shows as code,
 * highlighted as the language it is written in. A chart or visual instead
 * holds its place with a loader (`drafting`) — its source means little to
 * read and the rendered result replaces it — and fetches its renderer
 * meanwhile, so the result can paint as soon as the reply settles. An
 * interactive UI (`progressive`) renders what has arrived while it streams,
 * read-only until the reply settles.
 */
// The service drops these same fences from a side question's excerpt
// (`side_question/excerpt.rs`, `RENDERED_FENCES`), and the transcript counts on
// their height (`estimate-row-height.ts`): keep the three lists in step.
const RENDERED_FENCES = {
  mermaid: {
    highlight: "text",
    Component: MermaidDiagram,
    loading: (t: UiTranslator) =>
      t("conversation.stream.visual.loadingDiagram", "Loading diagram…"),
    drafting: null,
  },
  "vega-lite": {
    highlight: "json",
    Component: VegaLiteChart,
    loading: (t: UiTranslator) =>
      t("conversation.stream.visual.loadingChart", "Loading chart renderer…"),
    drafting: {
      label: (t: UiTranslator) => t("conversation.stream.visual.writingChart", "Writing chart…"),
      preload: loadVegaLiteChart,
    },
  },
  "cadencr-html": {
    highlight: "html",
    Component: HtmlVisual,
    loading: (t: UiTranslator) => t("conversation.stream.visual.loadingHtml", "Loading visual…"),
    drafting: {
      label: (t: UiTranslator) => t("conversation.stream.visual.writingHtml", "Writing visual…"),
      preload: loadHtmlVisual,
    },
  },
  "cadencr-ui": {
    highlight: "json",
    Component: GenerativeUiFence,
    loading: (t: UiTranslator) =>
      t("conversation.stream.visual.loadingInteractiveUi", "Loading interactive UI…"),
    drafting: {
      label: (t: UiTranslator) =>
        t("conversation.stream.visual.writingInteractiveUi", "Writing interactive UI…"),
      preload: loadGenerativeUi,
    },
  },
} as const;
type RenderedFence = keyof typeof RENDERED_FENCES;
/** Fences drawn from their partial source while they stream. */
const PROGRESSIVE_FENCES: ReadonlySet<RenderedFence> = new Set(["cadencr-ui"]);

function isRenderedFence(language: string): language is RenderedFence {
  return Object.hasOwn(RENDERED_FENCES, language);
}
const SHELL_LANGUAGES = new Set(["bash", "sh", "zsh", "shell", "console", "terminal"]);

/** True when any descendant of `node` is an `<img>` or `<picture>`. */
function hasImageDescendant(node: HastNode | undefined): boolean {
  for (const child of node?.children ?? []) {
    if (child.type !== "element") continue;
    if (child.tagName === "img" || child.tagName === "picture") return true;
    if (hasImageDescendant(child)) return true;
  }
  return false;
}

function isFenceClosed(
  content: string,
  node?: { position?: { end?: { line?: number } } },
): boolean {
  const endLine = node?.position?.end?.line;
  if (endLine == null) return true;
  const lastLine = content.split("\n")[endLine - 1];
  return lastLine !== undefined && /^\s{0,3}(```|~~~)/.test(lastLine);
}

type FencePosition = { start?: { line?: number }; end?: { line?: number } };

/**
 * Lines written so far, from the fence's source position: counting them in
 * the text would rebuild the whole fence on every streamed delta. Includes the
 * closing line once written.
 */
function writtenLines(position: FencePosition | undefined, t: UiTranslator): string {
  const lines = Math.max((position?.end?.line ?? 0) - (position?.start?.line ?? 0), 0);
  return t("conversation.stream.visual.linesWritten", {
    count: lines,
    defaultValue_zero: "0 lines",
    defaultValue_one: "{{count}} line",
    defaultValue_other: "{{count}} lines",
  });
}

/** Shown while a fence's renderer loads: bare for charts and visuals, in a code block for diagrams. */
function VisualFallback({
  language,
  code,
}: {
  language: RenderedFence;
  code: string;
}): ReactElement {
  const { t } = useUiTranslation();
  const { drafting, loading } = RENDERED_FENCES[language];
  if (drafting) {
    const height =
      rememberedHeight(code) ?? (language === "cadencr-html" ? INITIAL_HEIGHT : undefined);
    return <VisualLoading label={loading(t)} height={height} />;
  }
  return (
    <CodeBlockShell language={language} code={code} className={VISUAL_BLOCK_MARGIN}>
      <div className="p-3 text-xs text-muted-foreground">{loading(t)}</div>
    </CodeBlockShell>
  );
}

function DraftingVisual({
  label,
  position,
}: {
  label: (t: UiTranslator) => string;
  position?: FencePosition;
}) {
  const { t } = useUiTranslation();
  return <VisualLoading label={label(t)} detail={writtenLines(position, t)} />;
}

/** Module-level, so a table keeps its identity (and an open viewer) across option changes. */
const MarkdownTableOverride: NonNullable<Components["table"]> = ({ children }) => (
  <MarkdownTable>{children}</MarkdownTable>
);

/** Module-level, so an open link menu survives option changes. */
const MarkdownAnchor: NonNullable<Components["a"]> = ({ href, children, node }) => {
  const promptReference = parsePromptReferenceHref(href);
  if (promptReference) return <PromptReferenceLink {...promptReference} />;
  return (
    <MarkdownLink
      href={href}
      wrapsImage={isImageOnlyLabel(node)}
      containsImage={hasImageDescendant(node)}
    >
      {children}
    </MarkdownLink>
  );
};

interface MarkdownComponentOptions {
  contentRef: RefObject<string>;
  sendToTerminal?: (command: string) => void;
  isSettled: boolean;
  isStreaming: boolean;
  cacheHighlights?: boolean;
}

function buildCodeComponent({
  contentRef,
  sendToTerminal,
  isSettled,
  isStreaming,
  cacheHighlights = isSettled,
}: MarkdownComponentOptions): NonNullable<Components["code"]> {
  return ({ className, children, node, ...props }) => {
    const block = fenceOf(className, node);
    if (block) {
      const lang = block.language;
      const fence = isRenderedFence(lang) ? lang : null;
      // A settled reply with an unclosed fence was cut off: its code is all there is.
      const drafting = fence && !isSettled ? RENDERED_FENCES[fence].drafting : null;
      if (drafting && fence && PROGRESSIVE_FENCES.has(fence)) {
        return (
          <Suspense fallback={<DraftingVisual label={drafting.label} position={node?.position} />}>
            <GenerativeUiFence code={extractText(children)} streaming />
          </Suspense>
        );
      }
      if (drafting) {
        void drafting.preload();
        return <DraftingVisual label={drafting.label} position={node?.position} />;
      }
      const code = extractText(children).replace(/\n$/, "");
      if (fence && isSettled && isFenceClosed(contentRef.current, node)) {
        const { Component } = RENDERED_FENCES[fence];
        return (
          <Suspense fallback={<VisualFallback language={fence} code={code} />}>
            <Component code={code} />
          </Suspense>
        );
      }
      const highlightLanguage = fence ? RENDERED_FENCES[fence].highlight : lang;
      const showTerminalButton = SHELL_LANGUAGES.has(lang) && !!sendToTerminal;
      if (isLargeCodeBlock(code)) {
        return (
          <LargeCodeBlock
            language={lang}
            code={code}
            isStreaming={isStreaming}
            showTerminalButton={showTerminalButton}
            onSendToTerminal={sendToTerminal}
          />
        );
      }
      return (
        <MarkdownCodeBlock
          language={lang}
          highlightLanguage={highlightLanguage}
          code={code}
          fallback={children}
          cacheHighlights={cacheHighlights}
          showTerminalButton={showTerminalButton}
          onSendToTerminal={sendToTerminal}
        />
      );
    }
    return (
      <code className={INLINE_CODE_CLASS} {...props}>
        {children}
      </code>
    );
  };
}

export function buildMarkdownComponents({
  contentRef,
  sendToTerminal,
  isSettled,
  isStreaming,
  cacheHighlights = isSettled,
}: MarkdownComponentOptions): Components {
  return {
    ...PROSE_COMPONENTS,
    code: buildCodeComponent({
      contentRef,
      sendToTerminal,
      isSettled,
      isStreaming,
      cacheHighlights,
    }),
    a: MarkdownAnchor,
    img: ({ src, alt, title, width, height, node }) => (
      <MarkdownImg
        src={src}
        alt={alt}
        title={title}
        width={width}
        height={height}
        standing={imageStanding(node)}
      />
    ),
    table: MarkdownTableOverride,
  };
}
