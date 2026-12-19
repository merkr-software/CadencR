import { translateUi, useUiTranslation } from "@/lib/i18n/ui";
import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { ArrowUpRightIcon, Loader2Icon } from "lucide-react";
import { ProjectBadge } from "@/components/ProjectBadge";
import { useOpenDiffInEditor } from "@/components/diff/OpenDiffInEditorContext";
import { useLinkRouting, type LinkRouting } from "@/components/links/LinkRoutingContext";
import { parseConversationReferenceHref } from "@/components/prompt-editor/conversation-reference";
import {
  parseAgentFileHref,
  parseFileReferenceHref,
} from "@/components/prompt-editor/file-reference";
import { useFeatureProjectId } from "@/hooks/useFeatureProjectId";
import { useTouchLongPress } from "@/hooks/useTouchLongPress";
import { useMachineScope } from "@/lib/mesh/machine-scope";
import { isUserOpenableUrl } from "@/lib/safe-url";
import { machineDisplayName, useMachineRegistryStore } from "@/stores/machine-registry-store";
import {
  fileLinkDataAttributes,
  formatFileLocation,
  type FileLinkTarget,
} from "./file-link-target";
import { FileLinkTouchMenu } from "./FileLinkTouchMenu";
import { MachineConversationLink } from "./MachineConversationLink";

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
  const machine = useMachineScope();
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
  if (href && conversationFeatureId !== null && machine) {
    return (
      <MachineConversationLink nodeId={machine} featureId={conversationFeatureId} href={href}>
        {linkContent}
      </MachineConversationLink>
    );
  }
  if (href && conversationFeatureId !== null) {
    return (
      <ConversationReferenceLink featureId={conversationFeatureId} href={href} routing={routing}>
        {linkContent}
      </ConversationReferenceLink>
    );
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

/**
 * Dragging across link text to select it finishes with a click on the link;
 * opening it then would throw the selection away.
 */
function isSelectingLinkText(link: HTMLElement): boolean {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return false;
  for (let i = 0; i < selection.rangeCount; i++) {
    if (selection.getRangeAt(i).intersectsNode(link)) return true;
  }
  return false;
}

function ConversationReferenceLink({
  featureId,
  href,
  routing,
  children,
}: {
  featureId: number;
  href: string;
  routing: LinkRouting | null;
  children: ReactNode;
}): ReactElement {
  const { t } = useUiTranslation();
  const [isOpening, setIsOpening] = useState(false);
  return (
    <>
      <ConversationProjectBadge featureId={featureId} />
      <a
        href={href}
        aria-busy={isOpening}
        className="rounded-sm font-semibold text-[var(--chip-fuchsia-fg)] underline decoration-[var(--chip-fuchsia-fg)]/50 underline-offset-2 hover:bg-[var(--chip-fuchsia-bg)]/15 hover:decoration-[var(--chip-fuchsia-fg)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
        onClick={(event) => {
          event.preventDefault();
          if (!routing || isOpening) return;
          setIsOpening(true);
          void routing.activateConversation(featureId).finally(() => setIsOpening(false));
        }}
      >
        {children}
        {isOpening && (
          <Loader2Icon
            className="ml-1 inline size-3 animate-spin"
            aria-label={t(
              "conversation.stream.markdownLink.openingConversation",
              "Opening conversation",
            )}
          />
        )}
      </a>
    </>
  );
}

/**
 * The referenced conversation's project, so a link to another project reads
 * at a glance. It sits before the link, not inside it: copying a selection as
 * Markdown walks the link's children, and the label must still start with `@@`
 * for the copy to parse back into a reference. The word joiner keeps the badge
 * on the label's first line.
 */
function ConversationProjectBadge({ featureId }: { featureId: number }): ReactElement | null {
  const projectId = useFeatureProjectId(featureId);
  if (projectId === null) return null;
  return (
    <span aria-hidden className="select-none">
      <ProjectBadge
        projectId={projectId}
        size="xs"
        className="mr-1 inline-block align-[-0.1em] [&:not(img)]:align-[0.05em]"
      />
      {"\u2060"}
    </span>
  );
}

function FileReferenceLink({
  reference,
  openInEditor,
  children,
}: {
  reference: FileLinkTarget;
  openInEditor: ReturnType<typeof useOpenDiffInEditor>;
  children: ReactNode;
}): ReactElement {
  const anchorRef = useRef<HTMLAnchorElement | null>(null);
  // Mounted on the first long press, then kept for its exit animation.
  const [touchMenu, setTouchMenu] = useState<"unmounted" | "open" | "closed">("unmounted");
  const openTouchMenu = useCallback(() => setTouchMenu("open"), []);
  const longPress = useTouchLongPress(openTouchMenu);
  const openFile = openInEditor
    ? (file: FileLinkTarget) => openInEditor(file.path, file.line, file.col)
    : null;
  // In a conversation shown from another machine the file is there: say so
  // rather than offer an editor of this machine.
  const machine = useMachineScope();
  const machineName = useMachineRegistryStore((state) =>
    machine ? machineDisplayName(state, machine) : null,
  );
  const location = formatFileLocation(reference);
  // Translated only there: local transcripts render many file links.
  const elsewhere =
    machineName && !openFile
      ? translateUi("mesh.conversation.fileOnMachine", "This file is on {{machine}}", {
          machine: machineName,
        })
      : undefined;
  return (
    <>
      <a
        ref={anchorRef}
        href="#"
        {...fileLinkDataAttributes(reference)}
        // A long press opens the link's own menu: iOS's link preview (of "#")
        // would cover it.
        style={{ WebkitTouchCallout: "none" }}
        title={elsewhere ? `${location} — ${elsewhere}` : location}
        className="rounded-sm font-semibold text-[var(--acc-cyan)] underline decoration-[var(--acc-cyan)]/50 underline-offset-2 hover:bg-[var(--acc-cyan)]/10"
        onPointerDown={longPress.onPointerDown}
        onPointerMove={longPress.onPointerMove}
        onPointerUp={longPress.onPointerUp}
        onPointerCancel={longPress.onPointerCancel}
        onContextMenu={longPress.onContextMenu}
        onClick={(event) => {
          event.preventDefault();
          if (longPress.consumeLongPressClick()) return;
          if (isSelectingLinkText(event.currentTarget)) return;
          openFile?.(reference);
        }}
      >
        {children}
      </a>
      {touchMenu !== "unmounted" && (
        <FileLinkTouchMenu
          open={touchMenu === "open"}
          onOpenChange={(open) => setTouchMenu(open ? "open" : "closed")}
          target={reference}
          anchorRef={anchorRef}
          openFile={openFile}
        />
      )}
    </>
  );
}
