import {
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import { cn } from "@/lib/utils";
import type { DisplayItem } from "@/types/agent-stream";
import "./transcript-list.css";
import { mountPlan } from "./mount-plan";
import type { TranscriptScroll } from "./transcript-scroll";

interface TranscriptListProps {
  scroll: TranscriptScroll;
  items: readonly DisplayItem[];
  /** Must keep its identity while no row changes: every mounted row goes through it. */
  renderItem: (item: DisplayItem) => ReactNode;
  /** Room above the first row. */
  header: ReactNode;
  /** Under the last row: the working cursor, the blank room at the end. */
  footer: ReactNode;
}

/**
 * The transcript's rows, hung from its end.
 *
 * The scroller is a reversed column holding one child, the content, whose own
 * order is the usual one. A reversed column's scroll offset counts from its
 * end: the browser opens it on the last row, keeps it there while anything
 * grows or loads, and moves nothing in view when what is above changes. Only
 * the rows around the view are mounted (`mountPlan`); a blank box
 * on each side takes the room of the others.
 */
export const TranscriptList = memo(function TranscriptList({
  scroll,
  items,
  renderItem,
  header,
  footer,
}: TranscriptListProps): ReactElement {
  const range = useSyncExternalStore(scroll.subscribeRange, scroll.getRange);
  const plan = useMemo(() => mountPlan(items, scroll.heights, range), [items, range, scroll]);
  // History still to load goes above these rows: they hang from the bottom, or
  // they would move down there once it fills the view. For good, as the last of
  // it to load must not send a short conversation back up.
  const [hangs] = useState(() => items.some((item) => item.kind === "gap"));
  const scrollerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const rowsClipRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);

  // Attached before `committed` below runs for the first time.
  useLayoutEffect(() => {
    const [scroller, content] = [scrollerRef.current, contentRef.current];
    const [rowsClip, list] = [rowsClipRef.current, listRef.current];
    const footerBox = footerRef.current;
    if (!scroller || !content || !rowsClip || !list || !footerBox) return undefined;
    return scroll.attach({ scroller, content, rowsClip, list, footer: footerBox });
  }, [scroll]);
  useLayoutEffect(() => scroll.committed(items, plan.range), [items, plan, scroll]);

  return (
    <div
      ref={scrollerRef}
      data-testid="agent-stream-scroller"
      data-transcript-scroller=""
      className="transcript-scroller"
      // Scrollable from the keyboard, like any scroller without a control in it.
      tabIndex={0}
    >
      <div
        ref={contentRef}
        className={cn("transcript-content", !hangs && "transcript-content-from-top")}
      >
        {header}
        <div ref={rowsClipRef} className="transcript-rows-clip">
          <div ref={listRef} data-testid="agent-stream-rows" className="transcript-rows">
            <div aria-hidden style={{ height: plan.above }} />
            {items.slice(plan.start, plan.end).map((item) => (
              <div key={item.key} ref={scroll.observeRow} data-row-key={item.key}>
                {renderItem(item)}
              </div>
            ))}
            <div aria-hidden style={{ height: plan.below }} />
          </div>
        </div>
        <div ref={footerRef}>{footer}</div>
      </div>
    </div>
  );
});
