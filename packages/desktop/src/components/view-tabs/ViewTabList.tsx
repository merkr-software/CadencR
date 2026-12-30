import {
  useLayoutEffect,
  useRef,
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
  type ReactElement,
  type RefObject,
} from "react";

import { rovingTabIndex } from "@/components/feature-layout/phone-tab-bar";
import { scrollStripWithWheel } from "@/lib/scroll-strip-with-wheel";
import { cn } from "@/lib/utils";
import { hasModifier, isCloseKey } from "./close-key";
import { focusTabAfterClose } from "./focus-after-close";

/** The list's tabs that are on screen: a narrow row may hide some. */
function shownTabs(list: HTMLElement): HTMLElement[] {
  return Array.from(list.querySelectorAll<HTMLElement>("[role='tab']")).filter(
    // Not every DOM implements it (jsdom): there, every tab counts as shown.
    (tab) => typeof tab.checkVisibility !== "function" || tab.checkVisibility(),
  );
}

function isSelected(tab: HTMLElement): boolean {
  return tab.getAttribute("aria-selected") === "true";
}

/**
 * Arrow keys, Home and End move the focus along the tabs; Enter or Space picks
 * one. Focus alone picks nothing: a view may save its choice or load a file.
 */
function moveAlongTabs(event: KeyboardEvent<HTMLElement>, picks: boolean): void {
  if (hasModifier(event)) return;
  const tabs = shownTabs(event.currentTarget);
  const index = tabs.findIndex((tab) => tab === event.target);
  if (index === -1) return;
  const next = rovingTabIndex(event.key, index, tabs.length);
  if (next === null) return;
  event.preventDefault();
  tabs[next]?.focus();
  if (picks) tabs[next]?.click();
}

function revealSelected(list: HTMLElement): void {
  const selected = list.querySelector<HTMLElement>("[role='tab'][aria-selected='true']");
  const box = (
    selected?.closest<HTMLElement>("[data-view-tab]") ?? selected
  )?.getBoundingClientRect();
  if (!box || list.scrollWidth <= list.clientWidth) return;
  const listBox = list.getBoundingClientRect();
  if (box.left < listBox.left) list.scrollLeft -= listBox.left - box.left;
  else if (box.right > listBox.right) list.scrollLeft += box.right - listBox.right;
}

/**
 * Closing a tab from the keyboard takes the focused button away with it. The
 * focus then goes to the tab shown in its place, or, when another one was on
 * screen, to the one that took its position.
 */
function useFocusAfterClose(
  listRef: RefObject<HTMLDivElement | null>,
  count: number | undefined,
): Pick<ComponentPropsWithoutRef<"div">, "onKeyDownCapture" | "onBlur"> {
  const closed = useRef<{ index: number; selected: boolean } | null>(null);
  useLayoutEffect(() => {
    const last = closed.current;
    closed.current = null;
    if (!last || !listRef.current || document.activeElement !== document.body) return;
    const tabs = shownTabs(listRef.current);
    const next =
      (last.selected && tabs.find(isSelected)) || tabs[Math.min(last.index, tabs.length - 1)];
    if (next) focusTabAfterClose(next);
  }, [listRef, count]);
  return {
    // Before the tab's own handler, which closes it.
    onKeyDownCapture: (event) => {
      closed.current = null;
      if (!isCloseKey(event)) return;
      const tabs = shownTabs(event.currentTarget);
      const index = tabs.findIndex((tab) => tab === event.target);
      const tab = tabs[index];
      if (tab) closed.current = { index, selected: isSelected(tab) };
    },
    // The focus went elsewhere before anything closed (a file with unsaved changes
    // asks first): a later close is not this one. A removed tab leaves it nowhere.
    onBlur: (event) => {
      if (event.relatedTarget) closed.current = null;
    },
  };
}

interface ViewTabListProps extends Omit<
  ComponentPropsWithoutRef<"div">,
  "role" | "aria-label" | "onKeyDown" | "onKeyDownCapture" | "onBlur" | "onWheel"
> {
  /** Names the list for a screen reader. */
  label: string;
  /** The selected tab: it is brought back into view whenever this changes. */
  activeKey: string | null;
  /**
   * How many there are, those the row leaves out included: closing or adding one
   * can push the selected one out of view.
   */
  count?: number;
  /** Arrow keys pick the tab they reach: only where showing one costs nothing. */
  picksOnArrow?: boolean;
}

/**
 * The tabs of a view's row (`VIEW_ROW_CLASS`): Git's views, the open files, the
 * browser's pages. On one line that scrolls with the wheel, without a scrollbar
 * over the tabs, and never leaves the selected one out of view.
 */
export function ViewTabList({
  label,
  activeKey,
  count,
  picksOnArrow = false,
  className,
  children,
  ...rest
}: ViewTabListProps): ReactElement {
  const listRef = useRef<HTMLDivElement>(null);
  const closeHandlers = useFocusAfterClose(listRef, count);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === "undefined") return;
    // Reported after the frame's own layout: at the start, then when the row or
    // a tab before the selected one changes width.
    const observer = new ResizeObserver(() => revealSelected(list));
    observer.observe(list);
    for (const child of Array.from(list.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [activeKey, count]);
  return (
    <div
      {...rest}
      ref={listRef}
      role="tablist"
      data-view-tabs
      aria-label={label}
      {...closeHandlers}
      onKeyDown={(event) => moveAlongTabs(event, picksOnArrow)}
      onWheel={scrollStripWithWheel}
      className={cn(
        // One pixel over the row's line, where the selected tab draws its mark.
        "-mb-px flex min-w-0 overflow-x-auto overflow-y-hidden [scrollbar-width:none]",
        // A tab scrolled half out fades at the edge. The fade is as wide as a
        // tab's own padding: at rest it covers nothing.
        "[mask-image:linear-gradient(to_right,transparent,black_6px,black_calc(100%-6px),transparent)] has-focus-visible:[mask-image:none]",
        className,
      )}
    >
      {children}
    </div>
  );
}
