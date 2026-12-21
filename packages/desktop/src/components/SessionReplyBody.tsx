import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { streamScrollWriterFor } from "@/components/agent-session/stream-scroll-writer";
import { isInteractiveTarget } from "@/components/agent-prompt-focus";
import { Markdown } from "@/components/Markdown";
import { Button } from "@/components/ui/button";
import { suppressAutoScrollPin } from "@/lib/agent-scroll-suppression";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useMachineScope } from "@/lib/mesh/machine-scope";
import { hasActiveTextSelection } from "@/lib/shortcuts/dom-targets";
import { cn } from "@/lib/utils";
import {
  sessionReplyKey,
  useSessionReplyExpansionStore,
} from "@/stores/session-reply-expansion-store";
import type { AgentBlockData } from "@/types/agent-block";

/**
 * A folded reply shows 7rem whole and dissolves over the next 3rem, through a
 * mask like the truncated-content preview.
 */
const FOLDED_CLIP =
  "max-h-40 overflow-hidden [mask-image:linear-gradient(#000_7rem,transparent_10rem)]";

/** Folding starts past this, so "Show all" always uncovers a few lines at least. */
const FOLD_ABOVE_REM = 14;

/** Shorter text fits at any width: its row mounts without a layout read. */
const MAY_FOLD_CHARS = 240;
const MAY_FOLD_LINES = 6;
/** Longer prose folds at any width, without a layout read either. */
const SURELY_FOLDS_CHARS = 2000;

const CARD_CLASS =
  "w-full rounded-md border border-border/60 bg-muted/20 px-3 py-2 text-xs text-muted-foreground shadow-sm";

/**
 * The reply's entry in `useSessionReplyExpansionStore`. Null outside a
 * transcript row, and for content already behind its own "Show all".
 */
const SessionReplyFoldContext = createContext<string | null>(null);

/** Lets the reply drawn by this transcript row fold when it is long. */
export function SessionReplyFoldProvider({
  block,
  children,
}: {
  block: AgentBlockData;
  children: ReactNode;
}): ReactElement {
  const key = sessionReplyKey(useMachineScope(), block);
  return <SessionReplyFoldContext value={key}>{children}</SessionReplyFoldContext>;
}

/** A relayed answer's card: folded to its first lines when long, with "Show all". */
export function SessionReplyBody({ body }: { body: string }): ReactElement {
  const foldKey = useContext(SessionReplyFoldContext);
  if (foldKey === null) {
    return (
      <div className={CARD_CLASS}>
        <ReplyMarkdown body={body} />
      </div>
    );
  }
  return <FoldableReply body={body} foldKey={foldKey} />;
}

function ReplyMarkdown({ body }: { body: string }): ReactElement {
  return <Markdown content={body} className="session-reply-markdown" />;
}

function FoldableReply({ body, foldKey }: { body: string; foldKey: string }): ReactElement {
  const { t } = useUiTranslation();
  const rootRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const isLong = useIsLongReply(contentRef, body);
  const expanded = useSessionReplyExpansionStore((state) => state.expanded.has(foldKey));
  const setExpanded = useSessionReplyExpansionStore((state) => state.setExpanded);
  const folded = isLong && !expanded;

  const open = (): void => {
    suppressAutoScrollPin();
    setExpanded(foldKey, true);
  };
  const foldBack = (): void => {
    const fold = (): void => {
      suppressAutoScrollPin();
      setExpanded(foldKey, false);
    };
    const card = rootRef.current;
    const holdRows = card && topOutOfView(card) === "above" ? revealTop(card) : null;
    if (!holdRows) {
      fold();
      return;
    }
    // Next frame, the list can hold the reply where the scroll put it. Folded
    // before that, it would hold the row below, and the reply would leave the view.
    requestAnimationFrame(() => {
      holdRows();
      fold();
    });
  };
  // Nothing scrolls the folded clip but the browser, bringing a link focused
  // past the fold into view: the reply opens rather than lose its first lines,
  // and the link, moved by that, comes back into view.
  const openOnFocus = (): void => {
    open();
    requestAnimationFrame(() => {
      const focused = document.activeElement;
      if (!focused || !contentRef.current?.contains(focused)) return;
      if (topOutOfView(focused) !== null) revealTop(focused);
    });
  };

  return (
    // The whole folded card opens it, for the pointer; the button is the
    // keyboard's way in, and alone folds it back: a click while reading never does.
    <div
      ref={rootRef}
      className={cn(
        CARD_CLASS,
        folded && "cursor-pointer transition-colors hover:border-border hover:bg-muted/40",
      )}
      onClick={folded ? (event) => isPlainCardClick(event) && open() : undefined}
    >
      <div className={cn(folded && FOLDED_CLIP)} onScroll={folded ? openOnFocus : undefined}>
        <div ref={contentRef} className="flow-root">
          <ReplyMarkdown body={body} />
        </div>
      </div>
      {isLong && (
        <Button
          type="button"
          variant="link"
          size="xs"
          className="mt-1 ml-auto flex h-auto w-fit p-0 text-xs font-medium phone:min-h-11"
          aria-expanded={expanded}
          onClick={expanded ? foldBack : open}
        >
          {expanded
            ? t("conversation.stream.fullContentPreview.showLess", "Show less")
            : t("conversation.stream.fullContentPreview.showAll", "Show all")}
        </Button>
      )}
    </div>
  );
}

/** Not a click on a link or control of the reply, nor the end of a text selection. */
function isPlainCardClick(event: MouseEvent<HTMLElement>): boolean {
  const { target, currentTarget } = event;
  // A menu or dialog the reply opened sits outside it but bubbles through it.
  if (!(target instanceof Element) || !currentTarget.contains(target)) return false;
  if (event.defaultPrevented || isInteractiveTarget(target)) return false;
  return !hasActiveTextSelection();
}

/** Whether the whole reply is tall enough to fold, at its current width. */
function useIsLongReply(contentRef: RefObject<HTMLElement | null>, body: string): boolean {
  // Not with a fence: long lines scroll sideways, and a visual is not its source.
  const surelyFolds = body.length > SURELY_FOLDS_CHARS && !body.includes("```");
  const [isLong, setIsLong] = useState(surelyFolds);
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const measure = (): void => {
      // A hidden tab lays its rows out at no size: keep the last answer.
      if (content.offsetWidth === 0) return;
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setIsLong(content.offsetHeight > FOLD_ABOVE_REM * rem);
    };
    // Before the first paint, so a long reply never flashes open.
    const mayFold = body.length > MAY_FOLD_CHARS || body.split("\n").length > MAY_FOLD_LINES;
    if (mayFold && !surelyFolds) measure();
    // The width changes, and images or diagrams land later.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, [body, contentRef, surelyFolds]);
  return isLong;
}

function streamScrollerOf(element: Element): HTMLElement | null {
  return element.closest<HTMLElement>("[data-virtuoso-scroller]");
}

/** Which side of the transcript's view the element's top is on, null when in it. */
function topOutOfView(element: Element): "above" | "below" | null {
  const view = streamScrollerOf(element)?.getBoundingClientRect();
  if (!view) return null;
  const { top } = element.getBoundingClientRect();
  if (top < view.top) return "above";
  return top >= view.bottom ? "below" : null;
}

/** Scrolls the element's top to a quarter of the view (`revealBeforeResize`). */
function revealTop(element: Element): (() => void) | null {
  const scroller = streamScrollerOf(element);
  if (!scroller) return null;
  const view = scroller.getBoundingClientRect();
  const delta = element.getBoundingClientRect().top - view.top - view.height / 4;
  return streamScrollWriterFor(scroller).revealBeforeResize(delta);
}
