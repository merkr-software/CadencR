/**
 * `@cadencr/tab-kit/markdown`: Markdown other people wrote, drawn as the
 * desktop app draws a pull request description. Its own entry, with its own
 * stylesheet, so a tab that shows no Markdown carries none of it.
 *
 * The text is hostile until proven otherwise. HTML goes through GitHub's
 * sanitizer, links and images reach the outside only through the callbacks,
 * a long text is cut until the reader asks for the rest (the parser's worst
 * cases grow with the square of the length), and a text that cannot be drawn
 * is shown as it was written.
 */
import { Component, memo, useMemo, useState, type ReactElement, type ReactNode } from "react";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import {
  defaultRemarkPlugins,
  Streamdown,
  type Components,
  type StreamdownProps,
} from "streamdown";
import { MARKDOWN_BODY_CLASS, MARKDOWN_LINK_CLASS } from "@/components/markdown/shared/classes";
import {
  ExternalLinkMark,
  isImageOnlyLabel,
  PROSE_COMPONENTS,
  ScrollingTable,
} from "@/components/markdown/shared/prose";
import { PR_MARKDOWN_CLASS } from "@/components/pr-markdown";
import { cn } from "@/lib/utils";
import { keepLineBreaks } from "./markdown-breaks";
import { MarkdownCode } from "./markdown-code";
import { ImageLoader, MarkdownImage, type LoadImage } from "./markdown-image";
import { shallowEnough } from "./markdown-depth";

export interface MarkdownProps {
  /** The Markdown source; GitHub's flavor, HTML included. */
  content: string;
  className?: string;
  /**
   * Opens a link the reader clicked, always `https:`: pass `ui.openExternal`.
   * Without it, and for any other address, a link is plain text.
   */
  onOpenLink?: (url: string) => void;
  /**
   * Fetches an image from its address, exactly as written. A tab reaches no
   * network of its own: without it an image is its description. The first four
   * load as they come near the screen, the others when the reader asks. Keep
   * it stable: a new function loads again.
   */
  loadImage?: LoadImage;
  /**
   * Keeps the source's line breaks, as GitHub does in issues and comments.
   * Without it a paragraph flows, as in a README.
   */
  lineBreaks?: boolean;
}

/** Past this, the rest waits for the reader. */
const MAX_LENGTH = 20_000;

const HTML_PLUGINS: NonNullable<StreamdownProps["rehypePlugins"]> = [
  rehypeRaw,
  rehypeSanitize,
  shallowEnough,
];
const LINE_BREAK_PLUGINS = [...Object.values(defaultRemarkPlugins), keepLineBreaks];

/** Without a `<` there is no HTML to read nor to clean. */
const PLAIN_PLUGINS: NonNullable<StreamdownProps["rehypePlugins"]> = [shallowEnough];

export const Markdown = memo(function Markdown(props: MarkdownProps): ReactElement {
  // Another text starts over: cut again, with its own images.
  return <MarkdownText key={props.content} {...props} />;
});

function MarkdownText({
  content,
  className,
  onOpenLink,
  loadImage,
  lineBreaks,
}: MarkdownProps): ReactElement {
  const [whole, setWhole] = useState(false);
  const shown = useMemo(() => (whole ? content : beginning(content)), [content, whole]);
  const components = useMemo(() => componentsFor(onOpenLink), [onOpenLink]);
  return (
    <div className={cn("cadencr-markdown", MARKDOWN_BODY_CLASS, PR_MARKDOWN_CLASS, className)}>
      <AsWritten key={String(whole)} text={shown}>
        <ImageLoader load={loadImage}>
          <Streamdown
            mode="static"
            controls={false}
            lineNumbers={false}
            rehypePlugins={shown.includes("<") ? HTML_PLUGINS : PLAIN_PLUGINS}
            remarkPlugins={lineBreaks ? LINE_BREAK_PLUGINS : undefined}
            components={components}
          >
            {shown}
          </Streamdown>
        </ImageLoader>
      </AsWritten>
      {shown.length < content.length && (
        <button
          type="button"
          onClick={() => setWhole(true)}
          className="mt-3 w-full rounded-md border border-border bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          Show the rest of this long text
        </button>
      )}
    </div>
  );
}

/** Up to `MAX_LENGTH`, cut between two lines unless that would hide a very long one. */
function beginning(content: string): string {
  if (content.length <= MAX_LENGTH) return content;
  const line = content.lastIndexOf("\n", MAX_LENGTH);
  return content.slice(0, line > MAX_LENGTH / 2 ? line : MAX_LENGTH);
}

function componentsFor(onOpenLink: MarkdownProps["onOpenLink"]): Components {
  return {
    ...PROSE_COMPONENTS,
    code: MarkdownCode,
    table: ({ children }) => <ScrollingTable>{children}</ScrollingTable>,
    img: ({ src, alt, title, width, height }) => (
      <MarkdownImage src={src} alt={alt} title={title} width={width} height={height} />
    ),
    a: ({ href, children, node }) => {
      if (!onOpenLink || !href?.startsWith("https://")) return <>{children}</>;
      const badge = isImageOnlyLabel(node);
      return (
        <a
          href={href}
          title={href}
          rel="noopener noreferrer"
          data-image-link={badge || undefined}
          className={MARKDOWN_LINK_CLASS}
          onClick={(event) => {
            // The host refuses to navigate a tab anywhere.
            event.preventDefault();
            onOpenLink(href);
          }}
        >
          {children}
          {!badge && <ExternalLinkMark />}
        </a>
      );
    },
  };
}

/** Shows the source when it cannot be drawn: nested too deep, or a parser's failure. */
class AsWritten extends Component<{ text: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return <p className="font-mono text-xs whitespace-pre-wrap">{this.props.text}</p>;
  }
}
