import { createContext, useContext, type ReactElement, type ReactNode } from "react";
import { ArrowUpRightIcon } from "lucide-react";
import { useOpenDiffInEditor } from "@/components/diff/OpenDiffInEditorContext";
import { useLinkRouting } from "@/components/links/LinkRoutingContext";
import { parseConversationReferenceHref } from "@/components/prompt-editor/conversation-reference";
import {
  parseAgentFileHref,
  parseFileReferenceHref,
} from "@/components/prompt-editor/file-reference";
import { isUserOpenableUrl } from "@/lib/safe-url";
import { ConversationLink } from "./ConversationLink";
import { FileReferenceLink } from "./FileReferenceLink";
import { isSelectingLinkText } from "./link-selection";

/**
 * True while rendering inside a Markdown `<a>`. Prevents child image renderers
 * from nesting a `<button>` inside the anchor (e.g. linked status badges).
 */
const InsideMarkdownLinkContext = createContext(false);

export function useInsideMarkdownLink(): boolean {
  return useContext(InsideMarkdownLinkContext);
}

const LINK_CLASS =
  "text-[var(--acc-cyan)] underline underline-offset-2 hover:text-[var(--acc-purple)]";

/** Routes Markdown links through feature-aware file and conversation actions. */
export function MarkdownLink({
  href,
  children,
  wrapsImage = false,
  containsImage = wrapsImage,
}: {
  href?: string;
  children: ReactNode;
  /**
   * The label is only an image: a badge. It needs no external mark, and
   * `data-image-link` lets a prose scale space badge rows apart.
   */
  wrapsImage?: boolean;
  /** True when any descendant is an image; avoids a context fiber on text links. */
  containsImage?: boolean;
}): ReactElement {
  const routing = useLinkRouting();
  const openInEditor = useOpenDiffInEditor();
  const linkContent = containsImage ? (
    <InsideMarkdownLinkContext.Provider value={true}>{children}</InsideMarkdownLinkContext.Provider>
  ) : (
    children
  );
  // `@file` mentions carry their own scheme; agents write plain path links.
  // Those only become file links where an Editor can open them.
  const fileReference = href
    ? (parseFileReferenceHref(href) ?? (openInEditor ? parseAgentFileHref(href) : null))
    : null;
  if (href && fileReference !== null) {
    return (
      <FileReferenceLink reference={fileReference} openInEditor={openInEditor}>
        {linkContent}
      </FileReferenceLink>
    );
  }
  const conversationFeatureId = href ? parseConversationReferenceHref(href) : null;
  if (conversationFeatureId !== null) {
    return <ConversationLink featureId={conversationFeatureId}>{linkContent}</ConversationLink>;
  }
  if (!href) {
    return <a className={LINK_CLASS}>{linkContent}</a>;
  }
  // Markdown labels hide the URL (`[docs](https://…)`): name the destination
  // on hover and mark links that leave the conversation. A native `title`
  // keeps each link a bare <a> — a tooltip primitive per link is real cost in
  // a long, streaming transcript.
  const isWeb = isUserOpenableUrl(href);
  const title = isWeb ? href : undefined;
  // The word joiner forbids a line break before the icon (an SVG is an atomic
  // inline, so the browser would otherwise wrap it alone onto the next line).
  const externalMark =
    isWeb && !wrapsImage ? (
      <span aria-hidden className="select-none">
        {"\u2060"}
        <ArrowUpRightIcon className="ml-px inline size-[0.85em] align-[-0.05em] opacity-70" />
      </span>
    ) : null;
  if (!routing) {
    return (
      <a
        href={href}
        title={title}
        target="_blank"
        rel="noopener noreferrer"
        data-image-link={wrapsImage || undefined}
        className={LINK_CLASS}
      >
        {linkContent}
        {externalMark}
      </a>
    );
  }
  return (
    <a
      href={href}
      title={title}
      rel="noopener noreferrer"
      data-image-link={wrapsImage || undefined}
      className={LINK_CLASS}
      onClick={(event) => {
        // Never the default: it would navigate the app window itself. Web
        // links open on a plain click or tap; anything else (mailto:, paths,
        // fragments) keeps needing Cmd/Ctrl, since the router may refuse it.
        event.preventDefault();
        if (isSelectingLinkText(event.currentTarget)) return;
        if (isWeb || event.metaKey || event.ctrlKey) routing.activate(href);
      }}
      onMouseEnter={() => routing.setHoverLink(href)}
      onMouseLeave={() => routing.setHoverLink(null)}
    >
      {linkContent}
      {externalMark}
    </a>
  );
}
