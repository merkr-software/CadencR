import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useLatestRef } from "@/hooks/useLatestRef";
import { animationsDisabled } from "@/lib/animations/animations-disabled";
import {
  mapFrame,
  panesNear,
  panesOutOfView,
  scrollTargetFor,
  type StripGeometry,
  type StripMap,
} from "@/lib/agents-view/pane-geometry";
import { intArraysEqual } from "@/lib/utils";
import { usePaneAdmission } from "./usePaneAdmission";

/** How far out of view a pane loads its conversation, and lets go of it, in viewport widths. */
const MOUNT_MARGIN = 0.6;
const KEEP_MARGIN = 1;

export interface OutOfView {
  left: readonly number[];
  right: readonly number[];
}

const NONE: readonly number[] = [];
const NOTHING_OUT: OutOfView = { left: NONE, right: NONE };

interface UseStripScrollArgs {
  scrollerRef: RefObject<HTMLDivElement | null>;
  /** The map's frame around what is in view, moved without a render. */
  frameRef: RefObject<HTMLElement | null>;
  geometry: StripGeometry | null;
  map: StripMap | null;
  /** The grid on the strip: another one starts from its own beginning. */
  gridId: number;
  /** The panes whose state must be signalled when they are out of view. */
  calling: readonly number[];
  activeId: number | null;
  isZoomed: boolean;
}

export interface StripScroll {
  /** The panes that hold their conversation: those in view, and close to it. */
  live: ReadonlySet<number>;
  /** The panes the user can see, even in part. */
  inView: ReadonlySet<number>;
  outOfView: OutOfView;
  onScroll: () => void;
  /** Bring a pane whole into view, if it isn't. */
  reveal: (id: number, behavior?: ScrollBehavior) => void;
}

/**
 * Everything read from the strip's scroll position: which panes are in view,
 * which hold their conversation, which call from out of view, where the map's
 * frame stands. Scrolling renders only when one of the first three changes.
 */
export function useStripScroll(args: UseStripScrollArgs): StripScroll {
  const { scrollerRef, frameRef, geometry, map, gridId, calling, activeId, isZoomed } = args;
  const [visible, setVisible] = useState<readonly number[]>(NONE);
  const [outOfView, setOutOfView] = useState(NOTHING_OUT);
  const { held, want } = usePaneAdmission();

  const read = useCallback((): void => {
    const scroller = scrollerRef.current;
    if (!geometry || !scroller) {
      // Nobody on screen: those who come back wait for their turn again.
      want({ inView: NONE, around: NONE, keep: new Set() });
      return;
    }
    if (isZoomed) return;
    const { scrollLeft } = scroller;
    const frame = map && mapFrame(geometry, map, scrollLeft);
    if (frame && frameRef.current) {
      frameRef.current.style.transform = `translateX(${frame.left}px)`;
    }
    const next = panesOutOfView(geometry, calling, scrollLeft);
    setOutOfView((previous) =>
      intArraysEqual(previous.left, next.left) && intArraysEqual(previous.right, next.right)
        ? previous
        : next,
    );
    const inView = panesNear(geometry, scrollLeft, 0);
    setVisible((previous) => (intArraysEqual(previous, inView) ? previous : inView));
    want({
      inView,
      around: panesNear(geometry, scrollLeft, geometry.width * MOUNT_MARGIN).filter(
        (id) => !inView.includes(id),
      ),
      keep: new Set(panesNear(geometry, scrollLeft, geometry.width * KEEP_MARGIN)),
    });
  }, [calling, frameRef, geometry, isZoomed, map, scrollerRef, want]);

  const hasStrip = geometry !== null;
  const reveal = useReveal(scrollerRef, geometry, isZoomed);
  useKeepScrollThroughZoom(scrollerRef, hasStrip, isZoomed);
  useStartOnActive(scrollerRef, hasStrip ? gridId : null, activeId, reveal);
  useLayoutEffect(read, [read]);
  const onScroll = useFrameThrottle(read);

  const live = useMemo(
    // The active pane keeps its conversation while the user looks elsewhere: it
    // may hold the keyboard focus and a half-written message.
    () => new Set(activeId === null ? held : [...held, activeId]),
    [activeId, held],
  );
  const inView = useMemo(() => new Set(visible), [visible]);
  return useMemo(
    () => ({ live, inView, outOfView, onScroll, reveal }),
    [inView, live, onScroll, outOfView, reveal],
  );
}

function useReveal(
  scrollerRef: RefObject<HTMLDivElement | null>,
  geometry: StripGeometry | null,
  isZoomed: boolean,
): StripScroll["reveal"] {
  return useCallback(
    (id, behavior = "smooth") => {
      const scroller = scrollerRef.current;
      if (!geometry || !scroller || isZoomed) return;
      const left = scrollTargetFor(geometry, id, scroller.scrollLeft);
      if (left === null) return;
      scroller.scrollTo({ left, behavior: animationsDisabled() ? "instant" : behavior });
    },
    [geometry, isZoomed, scrollerRef],
  );
}

/** Coming back to the page, or to a grid, shows the pane last used, from the first frame. */
function useStartOnActive(
  scrollerRef: RefObject<HTMLDivElement | null>,
  /** Null while there is no strip. */
  gridId: number | null,
  activeId: number | null,
  reveal: StripScroll["reveal"],
): void {
  const start = useLatestRef({ activeId, reveal });
  const lastGridId = useRef(gridId);
  useLayoutEffect(() => {
    if (gridId === null) return;
    if (scrollerRef.current && lastGridId.current !== gridId) scrollerRef.current.scrollLeft = 0;
    lastGridId.current = gridId;
    const { activeId: id, reveal: show } = start.current;
    if (id !== null) show(id, "instant");
  }, [gridId, scrollerRef, start]);
}

function useFrameThrottle(callback: () => void): () => void {
  const latest = useLatestRef(callback);
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  return useCallback(() => {
    if (frame.current !== 0) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      latest.current();
    });
  }, [latest]);
}

/** The enlarged pane fills a strip that no longer scrolls; leaving it puts the view back. */
function useKeepScrollThroughZoom(
  scrollerRef: RefObject<HTMLDivElement | null>,
  /** The strip exists only while there are panes. */
  hasStrip: boolean,
  isZoomed: boolean,
): void {
  const kept = useRef(0);
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!hasStrip || !scroller) return undefined;
    if (isZoomed) {
      scroller.scrollLeft = 0;
      return undefined;
    }
    scroller.scrollLeft = kept.current;
    const remember = (): void => {
      kept.current = scroller.scrollLeft;
    };
    scroller.addEventListener("scroll", remember, { passive: true });
    return () => scroller.removeEventListener("scroll", remember);
  }, [hasStrip, isZoomed, scrollerRef]);
}
