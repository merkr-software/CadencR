import { useUiTranslation, translateUi } from "@/lib/i18n/ui";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type RefObject,
} from "react";
import type { VirtuosoHandle } from "react-virtuoso";
import type { DisplayItem } from "@/types/agent-stream";
import { markIndexAtFraction, type UserMessageMark } from "@/lib/agent-message-navigator";
import { promptPlainText } from "@/lib/prompt-plain-text";
import { cn } from "@/lib/utils";
import { forwardWheel } from "./message-navigator-scroll";
import { MessageNavigatorPreview, type RailBox } from "./MessageNavigatorPreview";
import { useAgentSessionContext } from "./agent-session-context";
import { StickyPrompt } from "./StickyPrompt";
import { useMessageNavigator, type MessageNavigatorControls } from "./useMessageNavigator";

/** Tick pitch while the rail has room; denser conversations compress to fit. */
const TICK_PITCH_PX = 14;
/**
 * The rail rests low, just above the composer: it grows upward from there,
 * oldest prompt on top, and never reaches into the composer's dissolve band.
 */
const RAIL_BOTTOM_PX = 44;
/** Space kept clear above the rail once it fills the stream's height. */
const RAIL_TOP_PX = 40;

interface MessageNavigatorProps {
  items: readonly DisplayItem[];
  virtuosoRef: RefObject<VirtuosoHandle | null>;
  scrollerRef: RefObject<HTMLElement | null>;
  controls: MessageNavigatorControls;
  shortcutsEnabled: boolean;
}

/** Vertical position of tick `index` along the rail, as a 0–1 fraction. */
function tickFraction(index: number, count: number): number {
  return (index + 0.5) / count;
}

/**
 * Dock-style magnification: the hovered tick stretches toward the transcript
 * and its neighbours follow at falling strength.
 */
function tickWidthPx(index: number, hovered: number | null, active: boolean): number {
  const rest = active ? 8 : 5;
  if (hovered === null) return rest;
  const strength = Math.max(0, 1 - Math.abs(index - hovered) / 3);
  return Math.max(rest, 5 + 7 * strength);
}

function railIndexFromPointer(
  event: ReactPointerEvent<HTMLElement> | ReactMouseEvent<HTMLElement>,
  count: number,
): number {
  const rect = event.currentTarget.getBoundingClientRect();
  return markIndexAtFraction((event.clientY - rect.top) / rect.height, count);
}

function tickLabel({ mark, index, count, projectName }: TickProps): string {
  const preview = promptPlainText(mark.text, { currentProject: projectName, maxChars: 80 });
  return translateUi(
    "conversation.stream.messageNavigator.jumpToMessageOf",
    "Jump to message {{position}} of {{count}}{{preview}}",
    { position: index + 1, count, preview: preview ? `: ${preview}` : "" },
  );
}

interface TickProps {
  mark: UserMessageMark;
  index: number;
  count: number;
  isActive: boolean;
  isHovered: boolean;
  /** Its turn is loading so this prompt can be reached. */
  isPending: boolean;
  /** Passed resolved, so only the ticks the magnification reaches re-render. */
  width: number;
  /** The conversation's project. */
  projectName: string | undefined;
}

const Tick = memo(function Tick(props: TickProps): ReactElement {
  const { index, count, isActive, isHovered, isPending, width } = props;
  const style: CSSProperties = {
    top: `${tickFraction(index, count) * 100}%`,
    width,
    // Thins out as the rail gets dense (`cqh` is the rail's own height), so
    // hundreds of prompts read as fine hairlines rather than a solid bar.
    height: `clamp(1px, calc(100cqh / ${count} * 0.35), 2px)`,
  };
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={tickLabel(props)}
      aria-current={isActive ? "location" : undefined}
      aria-busy={isPending || undefined}
      data-testid="message-navigator-tick"
      data-tick-index={index}
      style={style}
      className={cn(
        "absolute right-1 -translate-y-1/2 rounded-full",
        "transition-[width,background-color,box-shadow] duration-150 ease-[var(--ease-fluid)]",
        isActive
          ? "bg-primary shadow-[0_0_6px_color-mix(in_oklab,var(--primary)_55%,transparent)]"
          : "bg-muted-foreground/35",
        isHovered && !isActive && "bg-foreground/80",
        isPending && "animate-pulse bg-primary/70",
      )}
    />
  );
});

/**
 * "You are here": a band behind the ticks of the prompts whose turns are on
 * screen, from the turn at the top of the view to the one at its bottom.
 */
function VisibleRange({
  from,
  to,
  count,
}: {
  from: number;
  to: number;
  count: number;
}): ReactElement {
  const style: CSSProperties = {
    top: `${(from / count) * 100}%`,
    height: `${((to - from + 1) / count) * 100}%`,
  };
  return (
    <div
      aria-hidden
      data-testid="message-navigator-range"
      style={style}
      className={cn(
        "pointer-events-none absolute inset-x-0.5 min-h-1 rounded-[3px] bg-foreground/[0.07]",
        "transition-[top,height] duration-200 ease-[var(--ease-fluid)]",
      )}
    />
  );
}

interface RailProps {
  marks: UserMessageMark[];
  activeIndex: number;
  /** The turns on screen, for the visible range; null hides it. */
  range: { from: number; to: number } | null;
  pendingKey: string | null;
  isLoadingPrompts: boolean;
  onRequestFullHistory: () => void;
  onJump: (index: number) => void;
  /** Hands a wheel turned over the rail to the transcript; true once handed over. */
  onWheel: (event: WheelEvent) => boolean;
}

interface HoverState {
  index: number;
  /** Anchors the portaled preview. */
  rail: RailBox;
}

/** The rail's box and the top of the stream it sits in, in viewport coordinates. */
function measureRail(nav: HTMLElement): RailBox {
  const ceiling = nav.offsetParent?.getBoundingClientRect().top ?? 0;
  return { rect: nav.getBoundingClientRect(), ceiling };
}

/**
 * Binds `onWheel` to the element by hand: React's wheel listener is passive,
 * and a wheel handed to the transcript must not also scroll an ancestor (the
 * /agents grid).
 */
function useHandedOverWheel(
  ref: RefObject<HTMLElement | null>,
  onWheel: (event: WheelEvent) => boolean,
): void {
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const onNativeWheel = (event: WheelEvent): void => {
      if (onWheel(event)) event.preventDefault();
    };
    element.addEventListener("wheel", onNativeWheel, { passive: false });
    return () => element.removeEventListener("wheel", onNativeWheel);
  }, [ref, onWheel]);
}

// Memoized: the stream re-renders on every streaming delta, the rail's props don't change.
const MessageNavigatorRail = memo(function MessageNavigatorRail({
  marks,
  activeIndex,
  range,
  pendingKey,
  isLoadingPrompts,
  onRequestFullHistory,
  onJump,
  onWheel,
}: RailProps): ReactElement {
  const { t } = useUiTranslation();
  const { projectName } = useAgentSessionContext();
  const [hover, setHover] = useState<HoverState | null>(null);
  const navRef = useRef<HTMLElement>(null);
  const [pendingRail, setPendingRail] = useState<RailBox | null>(null);
  // Measured once per pending jump: anchors the progress card.
  useLayoutEffect(() => {
    const nav = navRef.current;
    setPendingRail(pendingKey === null || !nav ? null : measureRail(nav));
  }, [pendingKey]);
  useHandedOverWheel(navRef, onWheel);
  const hovered = hover?.index ?? null;
  const count = marks.length;
  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>): void => {
      // Touch has no hover: a tap jumps straight away without a preview flash.
      if (event.pointerType === "touch") return;
      const index = railIndexFromPointer(event, count);
      // `currentTarget` is cleared once the handler returns: capture it here.
      const nav = event.currentTarget;
      setHover((previous) =>
        previous?.index === index ? previous : { index, rail: measureRail(nav) },
      );
    },
    [count],
  );
  const onRailClick = useCallback(
    (event: ReactMouseEvent<HTMLElement>): void => {
      onRequestFullHistory();
      // `detail === 0` is a keyboard / assistive-tech activation of a tick
      // button: there is no pointer position, so trust the button's own index.
      const tick =
        event.target instanceof HTMLElement
          ? event.target.closest<HTMLElement>("[data-tick-index]")
          : null;
      const index =
        event.detail === 0 && tick
          ? Number(tick.dataset.tickIndex)
          : railIndexFromPointer(event, count);
      onJump(index);
    },
    [count, onJump, onRequestFullHistory],
  );
  const railStyle: CSSProperties = {
    bottom: RAIL_BOTTOM_PX,
    height: `min(${count * TICK_PITCH_PX}px, calc(100% - ${RAIL_BOTTOM_PX + RAIL_TOP_PX}px))`,
  };
  const pendingIndex = pendingKey === null ? -1 : marks.findIndex((m) => m.key === pendingKey);
  // While history pages in, the target's card stays up as the progress
  // indicator; hovering another tick takes it over.
  const shown: HoverState | null =
    hover ?? (pendingIndex >= 0 && pendingRail ? { index: pendingIndex, rail: pendingRail } : null);
  const shownMark = shown ? marks[shown.index] : undefined;

  return (
    <nav
      ref={navRef}
      aria-label={t("conversation.stream.messageNavigator.yourMessages", "Your messages")}
      aria-busy={isLoadingPrompts || undefined}
      data-testid="message-navigator"
      // Stands in the lane AgentStream reserves at the rows' right, just left
      // of the scrollbar's own lane (stream-column.css): it never covers a
      // message, and the scrollbar, overlay or classic, never covers it.
      className={cn(
        "absolute right-[var(--stream-scrollbar-lane,0px)] z-10 w-4 cursor-pointer [container-type:size]",
        isLoadingPrompts && "animate-pulse",
      )}
      style={railStyle}
      onPointerEnter={onRequestFullHistory}
      onFocus={onRequestFullHistory}
      onPointerMove={onPointerMove}
      onPointerLeave={() => setHover(null)}
      onClick={onRailClick}
    >
      {range && <VisibleRange from={range.from} to={range.to} count={count} />}
      {marks.map((mark, index) => (
        <Tick
          key={mark.key}
          mark={mark}
          index={index}
          count={count}
          isActive={index === activeIndex}
          isHovered={index === hovered}
          isPending={mark.key === pendingKey}
          width={tickWidthPx(index, hovered, index === activeIndex || mark.key === pendingKey)}
          projectName={projectName}
        />
      ))}
      {shownMark && shown && (
        <MessageNavigatorPreview
          mark={shownMark}
          index={shown.index}
          count={count}
          fraction={tickFraction(shown.index, count)}
          rail={shown.rail}
          loading={shownMark.key === pendingKey}
        />
      )}
    </nav>
  );
});

/**
 * Discreet map of the user's prompts along the agent stream's right edge.
 * Hover a tick to preview the message, click it to scroll there; ⌥↑ / ⌥↓ walk
 * the same list from the keyboard. With it, the sticky prompt: the prompt the
 * reply being read answers, recalled at the top. Each is a setting (Settings →
 * Appearance → Agent transcript).
 */
export const MessageNavigator = memo(function MessageNavigator({
  items,
  virtuosoRef,
  scrollerRef,
  controls,
  shortcutsEnabled,
}: MessageNavigatorProps): ReactElement | null {
  const {
    marks,
    activeIndex,
    topIndex,
    bottomIndex,
    topPromptHidden,
    pendingKey,
    hasMoreHistory,
    isLoadingPrompts,
    requestFullHistory,
    jumpTo,
  } = useMessageNavigator({
    items,
    virtuosoRef,
    scrollerRef,
    controls,
    shortcutsEnabled,
  });
  const { display } = controls;
  const onWheel = useCallback(
    (event: WheelEvent): boolean => {
      const scroller = scrollerRef.current;
      return scroller !== null && forwardWheel(scroller, event);
    },
    [scrollerRef],
  );
  // No band while no prompt's turn is on screen (above the first prompt). The
  // indexes were measured a frame ago: clamp them to the marks drawn now.
  const rangeTo = display.visibleRange ? Math.min(bottomIndex, marks.length - 1) : -1;
  const rangeFrom = rangeTo < 0 ? -1 : Math.min(Math.max(0, topIndex), rangeTo);
  // A new object only when the range moves: the memoized rail skips the other frames.
  const range = useMemo(
    () => (rangeFrom < 0 ? null : { from: rangeFrom, to: rangeTo }),
    [rangeFrom, rangeTo],
  );
  // A rail with a single tick has nowhere to jump unless older history sits
  // unloaded on the server (hovering or clicking loads its full prompt list).
  const showsRail =
    display.rail &&
    (marks.length >= 2 || (marks.length === 1 && hasMoreHistory) || isLoadingPrompts);
  const recalled = display.stickyPrompt && topPromptHidden ? marks[topIndex] : undefined;
  return (
    <>
      {showsRail && (
        <MessageNavigatorRail
          marks={marks}
          activeIndex={activeIndex}
          range={range}
          pendingKey={pendingKey}
          isLoadingPrompts={isLoadingPrompts}
          onRequestFullHistory={requestFullHistory}
          onJump={jumpTo}
          onWheel={onWheel}
        />
      )}
      {recalled && <StickyPrompt mark={recalled} index={topIndex} onJump={jumpTo} />}
    </>
  );
});
