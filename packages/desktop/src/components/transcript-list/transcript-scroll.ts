import type { DisplayItem } from "@/types/agent-stream";
import { animationsDisabled } from "@/lib/animations/animations-disabled";
import { recordDiagnosticEvent } from "@/lib/renderer-diagnostics";
import { whenTabMoved } from "@/components/feature-layout/tab-moves";
import { EndFollow } from "./end-follow";
import { estimateRowHeight } from "./estimate-row-height";
import { isHistoryGapRow } from "./gap-rows";
import { Listeners } from "./listeners";
import { askedIn, listenToReader, type ReaderAction } from "./reader-input";
import {
  followKey,
  lacksRows,
  needsRefill,
  nextRange,
  openingRange,
  RowHeights,
  trimmedRange,
  type Edges,
  type RowRange,
  type VisibleSpan,
} from "./row-range";
import { missBy, rowElement, type RowTarget } from "./row-target";
import { TailGlide } from "./tail-glide";
import { registerTranscript } from "./transcript-registry";
import { measureMountedRows, ROW_KEY_ATTRIBUTE } from "./view-anchor";
import { ViewHold, type TranscriptDom } from "./view-hold";

/** How long the click of a toggle may still be changing the layout (a card unfolding). */
const TOGGLE_HOLD_MS = 600;
/** How long a row jumped to stays where it landed while what is around it loads. */
const JUMP_HOLD_MS = 1500;

/**
 * The transcript's scroll owner: which rows are mounted, whether the view
 * follows the end, and every move of it. One per session; the list it drives
 * (`TranscriptList`) attaches its elements.
 *
 * The scroller is anchored to the transcript's end (`column-reverse`), so
 * `scrollTop` is 0 there and negative above. Following the bottom is then the
 * browser's own doing, with nothing to write as content grows or loads, and so
 * is staying put when rows above the view are mounted, measured or added.
 * `ViewHold` covers what is left. The same code runs on every platform.
 */
export class TranscriptScroll {
  readonly heights = new RowHeights<DisplayItem>(estimateRowHeight);
  private dom: TranscriptDom | null = null;
  private view: ViewHold | null = null;
  private glide: TailGlide | null = null;
  private rows: readonly DisplayItem[] = [];
  private range: RowRange = openingRange();
  private readonly end = new EndFollow();
  private footerHeight = 0;
  private refillFrame = 0;
  private target: RowTarget | null = null;
  private observer: ResizeObserver | null = null;
  private readonly rangeListeners = new Listeners();
  private readonly followingListeners = new Listeners();
  private readonly scrollListeners = new Listeners();
  private readonly resizeListeners = new Listeners();

  /** `isLive`: the agent is writing, so its output glides into view. */
  constructor(private readonly isLive: () => boolean = () => false) {}

  // --- For the list -------------------------------------------------------

  readonly subscribeRange = this.rangeListeners.subscribe;
  readonly getRange = (): RowRange => this.range;

  attach(dom: TranscriptDom): () => void {
    this.dom = dom;
    const view = new ViewHold(dom, (row) => !isHistoryGapRow(row), this.onRest);
    this.view = view;
    this.glide = new TailGlide(dom.scroller, dom.list);
    this.footerHeight = dom.footer.offsetHeight;
    const { scroller } = dom;
    const listening = new AbortController();
    const passive = { passive: true, signal: listening.signal };
    scroller.addEventListener("scroll", this.onScroll, passive);
    scroller.addEventListener("touchstart", view.motion.onTouchStart, passive);
    listenToReader(scroller, this.onReaderInput, listening.signal);
    // The list too: rows inserted where none is mounted only change its height.
    const watched = [scroller, dom.list, dom.footer];
    for (const element of watched) this.rowObserver()?.observe(element);
    const unregister = registerTranscript(scroller, this);
    const stopListening = whenTabMoved(scroller, () => this.restorePlace());
    return () => {
      listening.abort();
      for (const element of watched) this.observer?.unobserve(element);
      cancelAnimationFrame(this.refillFrame);
      this.refillFrame = 0;
      this.glide?.stop();
      this.glide = null;
      view.dispose();
      unregister();
      stopListening();
      this.view = null;
      this.dom = null;
    };
  }

  /** Ref of each mounted row: its height is measured while it is there. */
  readonly observeRow = (row: HTMLElement | null): (() => void) | undefined => {
    if (!row) return undefined;
    this.rowObserver()?.observe(row);
    return () => this.observer?.unobserve(row);
  };

  /**
   * The list committed `rows` as planned. What that moved is put back by the
   * resize observer, still before this frame is painted, once the rows have
   * settled: one measuring itself as it mounts (a wide code block folding to
   * its preview) has not here.
   */
  committed(rows: readonly DisplayItem[], range: RowRange): void {
    this.rows = rows;
    this.range = range;
    if (this.target && !this.target.smooth) this.land(this.target);
  }

  // --- For the session ----------------------------------------------------

  readonly subscribeFollowing = this.followingListeners.subscribe;
  readonly isFollowing = (): boolean => this.end.following;
  /** Heard on every scroll of the transcript, whoever moved it. */
  readonly subscribeScroll = this.scrollListeners.subscribe;
  /** Heard when rows or the view change size: at the end that sends no scroll. */
  readonly subscribeResize = this.resizeListeners.subscribe;

  /** Another conversation in the same list. */
  reset(): void {
    this.heights.clear();
    this.glide?.stop();
    this.scrollToEnd();
  }

  /** Goes to the last row, and follows it. */
  readonly scrollToEnd = (): void => {
    const { view } = this;
    this.target = null;
    view?.letGo();
    view?.halt();
    view?.moveTo(0);
    if (view) this.end.judge(view);
    this.setFollowing(true);
    this.setRange(openingRange(this.dom?.scroller.clientHeight));
  };

  /** The attached scroller, or null while the transcript shows no list. */
  get scroller(): HTMLElement | null {
    return this.dom?.scroller ?? null;
  }

  /** The row holding the reader's place; null at the end, which the view follows. */
  readerRow(): Element | null {
    const key = this.view?.rowKey;
    return this.dom && key != null ? rowElement(this.dom, key) : null;
  }

  /** Brings a row into view: how it gets there, or null when there is no such row. */
  showRow(target: RowTarget): "glide" | "cut" | null {
    const index = this.rows.findIndex((row) => row.key === target.key);
    const { dom, view } = this;
    if (index < 0 || !dom || !view) return null;
    view.letGo();
    // Nothing to aim with in a tab that is not shown: `restorePlace` does it then.
    this.target = view.hidden ? { ...target, smooth: false } : target;
    if (view.hidden) return "cut";
    view.halt();
    if (target.smooth && this.glideTo(target)) return "glide";
    this.target = { ...target, smooth: false };
    this.setFollowing(false);
    const rowEnd = this.heights.below(this.rows, index);
    const rowHeight = this.heights.of(this.rows[index]);
    const height = dom.scroller.clientHeight;
    const far =
      target.at === "center" ? rowEnd + (rowHeight + height) / 2 : rowEnd + rowHeight + target.at;
    view.moveTo(far - height + this.footerHeight);
    const range = { near: Math.max(0, far - 1.5 * height), far: far + height / 2 };
    // Lands in the commit that mounts the row, or at once when it is there.
    this.setRange({ ...range, key: target.key, keyDistance: rowEnd, sinceGap: false });
    return "cut";
  }

  /** Moves the view by `delta` px (down when positive) for something the reader asked to see. */
  scrollBy(delta: number): void {
    if (!this.view || delta === 0) return;
    // It takes over from a glide under way, which would come back when it ends.
    if (this.target?.smooth) this.target = null;
    this.view.moveTo(this.view.distanceToEnd - delta);
    this.afterScroll();
  }

  /** Keeps `element` where it is on screen while a change the reader asked for unfolds. */
  holdElement(element: Element): void {
    this.view?.hold(element, TOGGLE_HOLD_MS);
  }

  // --- Events -------------------------------------------------------------

  private readonly onScroll = (): void => {
    const { view } = this;
    // A hidden tab has no layout to read a place from: it keeps the one it had.
    if (!view || view.hidden) return;
    if (!view.takeOwnScroll()) view.motion.scrolled();
    this.takeIn();
    view.stopAtEnd();
    this.afterScroll();
  };

  /**
   * Takes in what changed since the last frame, ahead of the resize observer,
   * which comes after scroll events and animation frames. Told apart from the
   * reader's scroll, and before asking where the view is: rows landed below it
   * would make it seem elsewhere, and others be mounted in place of the reader's.
   */
  private takeIn(): boolean {
    const { view, dom } = this;
    if (!view || !dom || view.hidden) return false;
    if (!this.end.following) measureMountedRows(dom.list, this.heights);
    return this.keep(view);
  }

  private keep(view: ViewHold): boolean {
    const before = view.distanceToEnd;
    const moved = view.keep();
    this.end.changed(view.distanceToEnd - before);
    return moved;
  }

  private afterScroll(): void {
    const { view } = this;
    if (!view) return;
    this.setFollowing(this.end.judge(view));
    if (!this.end.following) view.capture();
    this.refill();
    this.scrollListeners.notify();
  }

  private readonly onResize = (entries: ResizeObserverEntry[]): void => {
    for (const { target, borderBoxSize } of entries) {
      const height = borderBoxSize?.[0]?.blockSize ?? 0;
      if (target === this.dom?.footer) {
        this.footerHeight = height;
        const gap = target.querySelector<HTMLElement>("[data-stream-end-gap]")?.offsetHeight;
        // None in a hidden tab: it keeps the one it had.
        if (gap) this.end.gap = gap;
      }
      const key = target.getAttribute(ROW_KEY_ATTRIBUTE);
      // A row in a hidden tab has no height: it keeps the one it had.
      if (key !== null && height > 0) this.heights.set(key, height);
    }
    if (!this.view || this.view.hidden) return;
    this.restorePlace();
    // Last: it writes styles, and nothing above should have to lay them out.
    this.glide?.follow(this.rows, this.heights, this.end.following && this.isLive());
    this.resizeListeners.notify();
  };

  /**
   * Puts the view back where scrolling left it: something changed height, or
   * the scroller was moved in the document, which resets its offset.
   */
  private restorePlace(): void {
    const { view, target } = this;
    if (!view || view.hidden) return;
    if (target && !target.smooth) {
      this.target = null;
      if (this.showRow(target)) return;
    }
    if (this.keep(view)) this.afterScroll();
    view.catchUp();
    this.reachEnd();
    this.refill();
  }

  private readonly onRest = (): void => {
    if (this.target?.smooth) this.land(this.target);
    this.afterScroll();
    if (!this.end.following) return;
    if (this.end.returning) this.reachEnd();
    this.mount(trimmedRange(this.range, this.visibleSpan()));
  };

  /**
   * What the reader acts on stays under their pointer when that changes its
   * height, wherever the view is: at once (a toggle), or once what they asked
   * for has loaded, which the component then says (`suppressAutoScrollPin`).
   */
  private readonly onReaderInput = (action: ReaderAction | null): void => {
    const { view, dom } = this;
    this.target = null;
    view?.letGo();
    if (!view || !dom || !action) return;
    const asked = (): boolean => askedIn(dom.scroller);
    view.hold(action.element, action.toggles ? TOGGLE_HOLD_MS : 0, asked);
  };

  // --- Moves --------------------------------------------------------------

  private glideTo(target: RowTarget): boolean {
    const { dom } = this;
    if (!dom) return false;
    const { scroller } = dom;
    const miss = missBy(dom, target);
    if (miss === null || Math.abs(miss) > 1.5 * scroller.clientHeight) return false;
    this.view?.settle();
    const top = Math.min(0, scroller.scrollTop + miss);
    // Nothing to scroll sends no event to arrive on.
    if (Math.abs(top - scroller.scrollTop) < 1) this.land(target);
    else scroller.scrollTo({ top, behavior: "smooth" });
    return true;
  }

  private land(target: RowTarget): void {
    const { view, dom } = this;
    if (!view || !dom || view.hidden) return;
    // The rows around it were just mounted: told by their estimates still, the
    // view would seem to be elsewhere, and other rows be mounted in their place.
    measureMountedRows(dom.list, this.heights);
    const miss = missBy(dom, target);
    const row = rowElement(dom, target.key);
    if (miss === null || !row) return;
    this.target = null;
    if (Math.abs(miss) >= 1) view.moveTo(view.distanceToEnd - miss);
    view.hold(row, JUMP_HOLD_MS);
    // What the reader read before the jump may still be on screen.
    view.release();
    this.afterScroll();
    target.onArrive?.(row);
  }

  // --- State --------------------------------------------------------------

  private setFollowing(following: boolean): void {
    if (this.end.following === following) return;
    recordDiagnosticEvent("scroll", { following });
    this.end.following = following;
    if (following) this.view?.release();
    else {
      // A glide in flight becomes scroll offset: the rows stay where they are.
      const rest = this.glide?.release() ?? 0;
      if (rest > 0) this.view?.absorb(rest);
      this.view?.capture();
    }
    this.setRange(this.keyed(this.range));
    this.followingListeners.notify();
  }

  /** The view follows the end, but stopped short of it: goes the rest of the way. */
  private reachEnd(): void {
    const { view, dom } = this;
    if (!view || !dom || !this.end.following || view.holding || view.motion.active) return;
    if (animationsDisabled()) view.moveTo(0);
    else if (view.distanceToEnd >= 1) dom.scroller.scrollTo({ top: 0, behavior: "smooth" });
  }

  private setRange(range: RowRange): void {
    this.range = range;
    this.rangeListeners.notify();
  }

  /** `edges` as a range that keeps with what is on screen: the end, or the reader's row. */
  private keyed({ near, far }: Edges): RowRange {
    const { following } = this.end;
    const key = following ? null : (this.view?.rowKey ?? null);
    const index = key === null ? -1 : this.rows.findLastIndex((row) => row.key === key);
    const sinceGap = following && this.range.sinceGap;
    if (index < 0) return { near, far, key: null, keyDistance: 0, sinceGap };
    return { near, far, key, keyDistance: this.heights.below(this.rows, index), sinceGap };
  }

  private visibleSpan(): VisibleSpan {
    const near = (this.view?.distanceToEnd ?? 0) - this.footerHeight;
    const height = this.dom?.scroller.clientHeight ?? 0;
    return { near, far: near + height, total: this.heights.below(this.rows, -1) };
  }

  /** Mounts rows ahead of the view: at once where it lacks some, else a step a frame. */
  private refill(step = false): void {
    const view = this.visibleSpan();
    if (view.far <= view.near) return;
    // Rows under the reader's place may have been measured since it was set.
    this.range = followKey(this.range, this.rows, this.heights);
    if (step || lacksRows(this.range, view)) this.mount(nextRange(this.range, view));
    if (this.refillFrame || !needsRefill(this.range, view)) return;
    this.refillFrame = requestAnimationFrame(() => {
      this.refillFrame = 0;
      if (this.takeIn()) this.afterScroll();
      this.refill(true);
    });
  }

  private mount(edges: Edges): void {
    if (edges.near === this.range.near && edges.far === this.range.far) return;
    this.setRange(this.keyed(edges));
  }

  private rowObserver(): ResizeObserver | null {
    if (typeof ResizeObserver === "undefined") return null;
    return (this.observer ??= new ResizeObserver(this.onResize));
  }
}
