import { memo, useMemo, useRef, useState, type ReactElement } from "react";
import {
  Streamdown,
  defaultUrlTransform,
  type AnimateOptions,
  type StreamdownProps,
  type UrlTransform,
} from "streamdown";
import "streamdown/styles.css";
import "./markdown/stream-reveal.css";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import { cn } from "@/lib/utils";
import { useCodeBlockActions } from "@/components/CodeBlockActionsContext";
import { parseConversationReferenceHref } from "@/components/prompt-editor/conversation-reference";
import { parseFileReferenceHref } from "@/components/prompt-editor/file-reference";
import { fileReferenceRemarkPlugin } from "@/components/prompt-editor/file-reference-remark-plugin";
import type { PromptReferenceOptions } from "@/components/prompt-editor/prompt-syntax";
import { defaultRemarkPlugins } from "streamdown";
import {
  AGENT_FILE_HREF_SCHEME,
  protectAgentFileHrefs,
  restoreAgentFileHrefs,
} from "@/components/markdown/agent-file-href-sanitize";
import { INCOMPLETE_MARKDOWN_IMAGE_SRC } from "@/components/markdown-image";
import { buildMarkdownComponents } from "@/components/markdown/markdown-components";
import { callbackIdentity, markdownTreeCache } from "@/components/markdown/markdown-tree-cache";
import {
  parsePromptReferenceHref,
  PROMPT_REFERENCE_SCHEME,
} from "@/components/markdown/prompt-reference-href";
import { MARKDOWN_BODY_CLASS } from "@/components/markdown/shared/classes";
import { markStandaloneImages } from "@/components/markdown/standalone-images";
import { promptRemarkPlugin } from "@/components/markdown/prompt-remark-plugin";
import { useStreamReveal } from "@/components/markdown/stream-reveal";
import "./dracula-highlight.css";

type RehypePlugins = NonNullable<StreamdownProps["rehypePlugins"]>;
type RemarkPlugins = NonNullable<StreamdownProps["remarkPlugins"]>;

interface MarkdownProps {
  content: string;
  className?: string;
  /**
   * When set, the rendered markdown tree is cached at module level so repeated
   * mounts (e.g. rows coming back as the user scrolls) skip the parse +
   * AST walk. Leave `undefined` for the actively streaming block so
   * partial-content states are not cached.
   */
  cacheKey?: string;
  /**
   * True only for the block currently receiving tokens. Drives Streamdown's
   * `mode`, which is what keeps the per-word animation spans off every other
   * block in the conversation.
   */
  isStreaming?: boolean;
  /**
   * The streaming block opens a reply: the first content it shows appears at
   * once, without the per-word fade. Later chunks fade in as usual.
   */
  instantFirstChunk?: boolean;
  /** Render settled content without retaining its potentially large trees globally. */
  disableCache?: boolean;
  /** A prompt: drawn as its composer drew it (see `promptRemarkPlugin`). */
  isPrompt?: boolean;
  /** Whether a word of the prompt is a command. Keep it stable: a new one parses again. */
  isCommand?: PromptReferenceOptions["isCommand"];
  /** The prompt's own project: conversations of other projects show theirs. */
  currentProject?: string;
}

/**
 * Reveal animation for streamed text: each new word fades in, through its
 * opacity or its text color (this name's keyframes): `markdown/stream-reveal.ts`
 * picks, and its stylesheet says why. `sep: "word"` over `"char"` is a budget
 * call: one animated span per character multiplies the style work of a fast
 * stream.
 *
 * Streamdown 2.6 fixes the old StrictMode bookkeeping issue. Keep stagger at
 * zero so long bursts never queue words behind an animation delay. Existing
 * words stay visible while only newly inserted words fade in. The exact
 * Streamdown version and regression tests keep this hot-path behavior stable.
 */
const STREAM_ANIMATION: AnimateOptions = {
  animation: "cadencr-reveal",
  duration: 120,
  easing: "ease-out",
  sep: "word",
  stagger: 0,
};

function preprocessContent(raw: string): string {
  return raw.replace(/---PLAN_START---|---PLAN_END---/g, "\n---\n");
}

const markdownUrlTransform: UrlTransform = (url, key, node) => {
  // Written by `promptRemarkPlugin` alone, for a user message.
  if (url.startsWith(`${PROMPT_REFERENCE_SCHEME}:`)) return "";
  // Only the exact image sentinel may reach our renderer, which consumes it
  // before an img/proxy is created. Pending links must not be navigable.
  if (/^streamdown:/i.test(url)) {
    return key === "src" && url === INCOMPLETE_MARKDOWN_IMAGE_SRC ? url : "";
  }
  return parseConversationReferenceHref(url) === null && parseFileReferenceHref(url) === null
    ? defaultUrlTransform(url, key, node)
    : url;
};

const promptUrlTransform: UrlTransform = (url, key, node) =>
  parsePromptReferenceHref(url) === null ? markdownUrlTransform(url, key, node) : url;

/**
 * Sanitization schema for raw HTML embedded in markdown. Agent output (which
 * repo or web content can influence via prompt injection) and repo-sourced
 * markdown are untrusted, so we render HTML through GitHub's default schema —
 * it drops `<script>`, event handlers, and dangerous URL schemes before they
 * reach the Electron renderer. We only widen it to keep our internal
 * `cadencr-conversation:` link scheme, which the default `href` allowlist would
 * otherwise strip, plus the envelope agent file links cross it in (see
 * `agent-file-href-sanitize.ts`).
 */
const sanitizeSchema: typeof defaultSchema = {
  ...defaultSchema,
  protocols: {
    ...defaultSchema.protocols,
    // The URL transform restricts streamdown to the loading sentinel; local
    // `file://` preview images cross sanitize inside `AGENT_FILE_HREF_SCHEME`.
    src: [...(defaultSchema.protocols?.src ?? []), "streamdown", AGENT_FILE_HREF_SCHEME],
    href: [
      ...(defaultSchema.protocols?.href ?? []),
      "cadencr-conversation",
      "cadencr-file",
      PROMPT_REFERENCE_SCHEME,
      AGENT_FILE_HREF_SCHEME,
    ],
  },
};

/**
 * Passing `rehypePlugins` *replaces* Streamdown's defaults (`rehype-raw`,
 * `rehype-sanitize`, `rehype-harden`) rather than extending them, so the raw-HTML
 * chain has to be spelled out here. Dropping `rehype-harden` costs nothing: its
 * defaults allow every protocol and prefix, and our own sanitize schema is the
 * thing actually restricting HTML.
 *
 * Both arrays are module constants because Streamdown caches its compiled
 * processor on plugin-array identity — rebuilding them per render would defeat
 * the cache on every streaming tick.
 */
const RAW_HTML_PLUGINS: RehypePlugins = [
  rehypeRaw,
  protectAgentFileHrefs,
  [rehypeSanitize, sanitizeSchema],
  restoreAgentFileHrefs,
  markStandaloneImages,
];
/** Prose has no `<`, so it skips the parse5 re-parse and the sanitize walk. */
const NO_RAW_HTML_PLUGINS: RehypePlugins = [markStandaloneImages];

/**
 * Module constant for the same reason RAW_HTML_PLUGINS is: Streamdown caches
 * its compiled processor on plugin-array identity, so a fresh array per
 * render would defeat that cache on every streaming tick. Spreading
 * `defaultRemarkPlugins` is required — passing `remarkPlugins` replaces
 * Streamdown's own defaults (GFM, etc.) rather than extending them.
 */
const DEFAULT_REMARK_PLUGINS = Object.values(defaultRemarkPlugins);
const REMARK_PLUGINS: RemarkPlugins = [...DEFAULT_REMARK_PLUGINS, fileReferenceRemarkPlugin];

/**
 * True while a streaming block still shows the first non-empty content it
 * rendered. Streamed content only grows, so it never matches again once the
 * next chunk lands.
 */
function useShowsFirstChunk(content: string, enabled: boolean): boolean {
  const [first, setFirst] = useState<string | null>(() =>
    enabled && content !== "" ? content : null,
  );
  if (enabled && first === null && content !== "") {
    // Render-phase update: re-renders before commit, leaves nothing pending.
    setFirst(content);
    return true;
  }
  return enabled && first === content;
}

export const Markdown = memo(function Markdown({
  content,
  className,
  cacheKey,
  isStreaming = false,
  instantFirstChunk = false,
  disableCache = false,
  isPrompt = false,
  isCommand,
  currentProject,
}: MarkdownProps) {
  const { sendToTerminal } = useCodeBlockActions();
  const rootRef = useRef<HTMLDivElement>(null);
  useStreamReveal(rootRef, isStreaming);
  const instant = useShowsFirstChunk(content, isStreaming && instantFirstChunk);
  // Both signals are required: callers opt stable blocks into caching with
  // `cacheKey`, while `isStreaming` fail-closes an accidentally keyed live block.
  const isSettled = cacheKey !== undefined && !isStreaming;
  // A prompt also depends on its commands and project, which the cache does not key.
  const shouldCache = isSettled && !disableCache && !isPrompt;
  // Streaming renderers read a mutable ref so their identity survives each token.
  // Settled renderers instead capture immutable content: a cached tree must not
  // observe this component instance later switching to a different block.
  const streamingContentRef = useRef(content);
  streamingContentRef.current = content;
  const settledContent = isSettled ? content : "";
  const components = useMemo(
    () =>
      isSettled
        ? buildMarkdownComponents({
            contentRef: { current: settledContent },
            sendToTerminal,
            isSettled: true,
            isStreaming: false,
            cacheHighlights: !disableCache,
          })
        : buildMarkdownComponents({
            contentRef: streamingContentRef,
            sendToTerminal,
            isSettled: false,
            isStreaming,
          }),
    [disableCache, isSettled, isStreaming, settledContent, sendToTerminal],
  );

  const remarkPlugins = useMemo<RemarkPlugins>(
    () =>
      isPrompt
        ? // First: it needs the source positions the file plugin drops.
          [
            ...DEFAULT_REMARK_PLUGINS,
            [promptRemarkPlugin, { isCommand, currentProject }],
            fileReferenceRemarkPlugin,
          ]
        : REMARK_PLUGINS,
    [currentProject, isCommand, isPrompt],
  );

  const tree = useMemo<ReactElement>(() => {
    // Streamdown splits the markdown into blocks and memoizes each one, so a
    // streaming tick re-parses only the block still being written instead of
    // the whole message — the difference between O(tokens) and O(message²).
    // `mode="static"` on settled blocks switches the animation machinery off
    // entirely, so history never pays for the per-word spans.
    const build = (): ReactElement => (
      <Streamdown
        // Its own memo ignores `remarkPlugins`: what they read needs a new one.
        key={`${callbackIdentity(isCommand)} ${currentProject ?? ""}`}
        mode={isStreaming ? "streaming" : "static"}
        // Withholding `animated` is what keeps the per-word spans off settled
        // blocks; `mode="static"` alone only stops the animation from firing.
        animated={isStreaming ? STREAM_ANIMATION : false}
        isAnimating={isStreaming}
        rehypePlugins={content.includes("<") ? RAW_HTML_PLUGINS : NO_RAW_HTML_PLUGINS}
        remarkPlugins={remarkPlugins}
        components={components}
        urlTransform={isPrompt ? promptUrlTransform : markdownUrlTransform}
        controls={false}
        lineNumbers={false}
      >
        {preprocessContent(content)}
      </Streamdown>
    );
    // A streaming tree carries per-word animation spans and partial content, so
    // it must never reach the cache that settled blocks read from. Today callers
    // never pass both, but that invariant lives in AgentBlock, not here.
    if (!shouldCache || cacheKey === undefined) return build();
    return markdownTreeCache.getOrCreate({ cacheKey, content, sendToTerminal }, build);
  }, [
    cacheKey,
    content,
    components,
    currentProject,
    isCommand,
    isPrompt,
    isStreaming,
    remarkPlugins,
    sendToTerminal,
    shouldCache,
  ]);

  return (
    <div
      ref={rootRef}
      className={cn(MARKDOWN_BODY_CLASS, isStreaming && "stream-reveal", className)}
      data-reveal-instant={instant ? "" : undefined}
      // Prose stays selectable on a touch screen, where the app's chrome is
      // not (`touch-press.css`).
      data-selectable-text=""
    >
      {tree}
    </div>
  );
});
