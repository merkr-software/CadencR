import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { lazy, Suspense, type ReactElement, type ReactNode, type RefObject } from "react";
import type { Components } from "streamdown";
import { CodeBlockShell } from "@/components/CodeBlockShell";
import { MarkdownImg } from "@/components/markdown-image";
import type { HastNode } from "@/components/markdown/agent-file-href-sanitize";
import { MarkdownLink } from "@/components/markdown/markdown-link";
import { parsePromptReferenceHref } from "@/components/markdown/prompt-reference-href";
import { PromptReferenceLink } from "@/components/markdown/PromptReferenceLink";
import { LargeCodeBlock, isLargeCodeBlock } from "@/components/markdown/LargeCodeBlock";
import { MarkdownCodeBlock, MarkdownTable } from "@/components/markdown/RichBlocks";
import { HtmlVisual, loadHtmlVisual, once } from "@/components/visuals/visual-loaders";
import { INITIAL_HEIGHT } from "@/components/visuals/visual-frame-height";
import { rememberedHeight } from "@/lib/visuals/height-cache";
import { VisualLoading } from "@/components/visuals/VisualStatus";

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

function extractText(children: ReactNode): string {
  if (typeof children === "string") return children;
  if (typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(extractText).join("");
  if (children && typeof children === "object" && "props" in children) {
    const element = children as React.ReactElement<{ children?: ReactNode }>;
    return extractText(element.props.children);
  }
  return "";
}

/**
 * Whether a link's label is images and nothing else: a badge. An icon beside
 * words (`<img> Open in X`) is still a text link and keeps its external mark.
 */
function isImageOnlyLabel(node: HastNode | undefined): boolean {
  const content = (node?.children ?? []).filter(
    (child) => child.type !== "text" || child.value?.trim(),
  );
  return (
    content.length > 0 &&
    content.every(
      (child) =>
        child.type === "element" && (child.tagName === "img" || child.tagName === "picture"),
    )
  );
}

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
    <CodeBlockShell language={language} code={code}>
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
    const match = /language-([\w-]+)/.exec(className || "");
    const isBlock = node?.position && node.position.start.line !== node.position.end.line;
    if (match || isBlock) {
      const lang = match?.[1] ?? "text";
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
      <code
        className="rounded bg-[color-mix(in_oklab,var(--acc-pink)_7%,transparent)] px-1 py-0.5 text-xs font-mono text-[color-mix(in_oklab,var(--acc-pink)_45%,var(--acc-purple))]"
        {...props}
      >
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
    h1: ({ children }) => (
      <h1 className="text-2xl font-bold mt-5 mb-2 text-[var(--acc-purple)]">{children}</h1>
    ),
    h2: ({ children }) => (
      <h2 className="text-xl font-bold mt-4 mb-2 text-[var(--acc-cyan)]">{children}</h2>
    ),
    h3: ({ children }) => (
      <h3 className="text-lg font-semibold mt-3 mb-1.5 text-[var(--acc-green)]">{children}</h3>
    ),
    h4: ({ children }) => (
      <h4 className="text-base font-semibold mt-2 mb-1 text-[var(--acc-orange)]">{children}</h4>
    ),
    h5: ({ children }) => (
      <h5 className="text-sm font-semibold mt-2 mb-1 text-[var(--acc-pink)]">{children}</h5>
    ),
    h6: ({ children }) => (
      <h6 className="text-xs font-semibold mt-1 mb-0.5 text-[var(--acc-yellow)]">{children}</h6>
    ),
    code: buildCodeComponent({
      contentRef,
      sendToTerminal,
      isSettled,
      isStreaming,
      cacheHighlights,
    }),
    pre: ({ children }) => <>{children}</>,
    a: MarkdownAnchor,
    img: ({ src, alt, title, width, height }) => (
      <MarkdownImg src={src} alt={alt} title={title} width={width} height={height} />
    ),
    // A `<source srcset>` would make the browser load its remote URL and skip
    // the `<img>` — which the CSP blocks, and which `MarkdownImg` may route
    // through a proxy. Unwrap `<picture>` so only the `img` override loads.
    picture: ({ children }) => <>{children}</>,
    source: () => null,
    // Streamdown sets `text-sm` on these, undoing preflight's smaller size.
    sub: ({ children }) => <sub className="text-[0.8em]">{children}</sub>,
    sup: ({ children }) => <sup className="text-[0.8em]">{children}</sup>,
    table: MarkdownTableOverride,
    th: ({ children }) => (
      <th className="border border-border bg-muted px-2 py-1 text-left font-semibold">
        {children}
      </th>
    ),
    td: ({ children }) => <td className="border border-border px-2 py-1">{children}</td>,
    blockquote: ({ children }) => (
      <blockquote className="my-1 border-l-2 border-[var(--acc-comment)] pl-3 text-[var(--acc-comment)] italic">
        {children}
      </blockquote>
    ),
    ul: ({ children }) => <ul className="my-1 ps-[2em] list-disc space-y-0.5">{children}</ul>,
    ol: ({ children, start }) => (
      <ol start={start} className="my-1 ps-[2em] list-decimal space-y-0.5">
        {children}
      </ol>
    ),
    hr: () => <hr className="my-3 border-border" />,
    p: ({ children }) => <p className="my-1">{children}</p>,
  };
}
