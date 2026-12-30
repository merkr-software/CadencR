import {
  anchorAtTop,
  anchorDrift,
  anchorInView,
  anchorOnElement,
  refreshAnchor,
  ROW_KEY_ATTRIBUTE,
  type ViewAnchor,
} from "./view-anchor";
import { ScrollMotion } from "./scroll-motion";

/** Layout noise: never worth moving the view for. */
const DRIFT_EPSILON_PX = 0.5;

export interface TranscriptDom {
  scroller: HTMLElement;
  /** The scroller's one child: the header, the rows, the footer. */
  content: HTMLElement;
  /** The box around `list`: cuts off what a glide (`TailGlide`) draws below it. */
  rowsClip: HTMLElement;
  /** The rows' parent. */
  list: HTMLElement;
  footer: HTMLElement;
}

/** An element kept where it is on screen, even at the bottom. */
interface Held {
  anchor: ViewAnchor;
  until: number;
  /** Holds it past `until` too, whenever it answers true. Null: let go then. */
  later: (() => boolean) | null;
}

/**
 * Keeps what the reader sees in place.
 *
 * The scroller is anchored to the transcript's end, so the browser itself
 * keeps the view still when anything changes **above** it, and at the bottom
 * whatever changes. That leaves one case to this class: something changing
 * height **below** the reader's place (a reply streaming in, an image under
 * the line being read, a tool card they open), or the view itself changing
 * height. It measures how far their place moved, before the frame is painted,
 * and moves the view by as much.
 *
 * At rest that is one write of the scroll offset. While the reader scrolls it
 * is not: iOS scrolls on its own thread, and an offset written under its
 * momentum lands late or not at all. The change is then taken off the
 * content's end instead (a negative margin: `owed`), which moves nothing on
 * any thread, and becomes scroll offset once the view is at rest.
 */
export class ViewHold {
  readonly motion = new ScrollMotion(() => this.rest());
  private anchor: ViewAnchor | null = null;
  private held: Held | null = null;
  /** Px the content grew below the reader that the scroll offset does not count yet. */
  private owed = 0;
  /** Where the last write left the offset: the `scroll` event reporting it is not the reader's. */
  private writtenTop: number | null = null;
  /**
   * The offset last written or reported by a `scroll` event. One found
   * elsewhere was not scrolled there: moving the transcript to another pane
   * takes its elements out of the document, which resets it silently.
   */
  private scrolledTop: number;
  /** The view came to rest in a hidden tab, where nothing can be read or moved. */
  private restDue = false;

  constructor(
    private readonly dom: TranscriptDom,
    private readonly canAnchor: (row: Element) => boolean,
    private readonly onRest: () => void,
  ) {
    this.scrolledTop = dom.scroller.scrollTop;
  }

  /** Distance from the view's bottom edge to the end of the content, in px. */
  get distanceToEnd(): number {
    return Math.max(0, this.owed - this.scrolledTop);
  }

  get overflow(): number {
    const { scrollHeight, clientHeight } = this.dom.scroller;
    return scrollHeight - clientHeight;
  }

  /** The row holding the reader's place: the one held, when there is one. */
  get rowKey(): string | null {
    const anchor = this.holding ? this.held?.anchor : this.anchor;
    const row = anchor?.points.at(-1)?.element;
    return row?.getAttribute(ROW_KEY_ATTRIBUTE) ?? null;
  }

  /** Whether the offset is elsewhere than scrolling left it. */
  private get strayed(): boolean {
    return Math.abs(this.dom.scroller.scrollTop - this.scrolledTop) >= 1;
  }

  /**
   * Whether the content got too short for where the view was: the browser put
   * the offset at the transcript's start, and moved no row. `keep` takes it in.
   */
  private get shortened(): boolean {
    if (this.motion.byTouch) return false;
    const start = -this.overflow;
    return this.scrolledTop < start - 1 && Math.abs(this.dom.scroller.scrollTop - start) <= 1;
  }

  /** A tab that is not shown has no layout. */
  get hidden(): boolean {
    return this.dom.scroller.clientHeight === 0;
  }

  /** Whether the `scroll` event being handled reports a write of this class. */
  takeOwnScroll(): boolean {
    if (this.shortened) return true;
    this.scrolledTop = this.dom.scroller.scrollTop;
    const own = this.writtenTop !== null && Math.abs(this.scrolledTop - this.writtenTop) < 1;
    this.writtenTop = null;
    return own;
  }

  /** Takes the reader's place from what is on screen now. */
  capture(): void {
    const { scroller, list } = this.dom;
    if (this.anchor && anchorInView(scroller, this.anchor)) {
      this.anchor = refreshAnchor(scroller, this.anchor);
      return;
    }
    this.anchor = anchorAtTop(scroller, list, this.canAnchor);
  }

  /** The view follows the end: the browser holds it, there is no place to keep. */
  release(): void {
    this.anchor = null;
  }

  /** Keeps `element` where it is for `ms`, and whenever `later`, over the reader's place and the bottom. */
  hold(element: Element, ms: number, later: Held["later"] = null): void {
    const anchor = anchorOnElement(this.dom.scroller, element);
    this.held = { anchor, until: performance.now() + ms, later };
  }

  letGo(): void {
    this.held = null;
  }

  /** Whether an element is held now: the bottom is not followed meanwhile. */
  get holding(): boolean {
    const { held } = this;
    if (!held || performance.now() < held.until) return held !== null;
    if (held.later) return held.later();
    this.held = null;
    return false;
  }

  /**
   * Puts the view back after a layout change, before it is painted. Returns
   * whether it moved. At the end, with nothing held, there is nothing to keep.
   */
  keep(): boolean {
    const { scroller } = this.dom;
    // Told from where scrolling left the view: the offset may not reach it any more.
    const { scrolledTop } = this;
    if (this.strayed && !this.motion.byTouch) this.write(scrolledTop);
    const held = this.holding ? this.held : null;
    const anchor = held?.anchor ?? this.anchor;
    const drift = anchor && anchorDrift(scroller, anchor, scrolledTop);
    // Nothing of it is left: its row was replaced whole.
    if (drift === null && held) this.held = null;
    const moves = drift !== null && Math.abs(drift) > DRIFT_EPSILON_PX;
    const left = anchor && moves ? this.putBack(anchor, drift, scrolledTop) : (drift ?? 0);
    if (this.held) this.held.anchor = refreshAnchor(scroller, this.held.anchor, held ? left : 0);
    if (!this.anchor) return moves;
    // Its line was replaced (highlighted, streamed again): its ancestors only
    // tell where the row is, not where that line went.
    if (this.anchor.points[0]?.element.isConnected) {
      this.anchor = refreshAnchor(scroller, this.anchor, held ? 0 : left);
    } else this.capture();
    return moves;
  }

  /**
   * Undoes `drift`, and returns what is left of it: the fraction of a pixel an
   * offset cannot express. Kept rather than accepted, or an unfolding that
   * takes thirty frames would slide by as many of them.
   */
  private putBack(anchor: ViewAnchor, drift: number, scrolledTop: number): number {
    this.shift(drift);
    const left = anchorDrift(this.dom.scroller, anchor, scrolledTop) ?? 0;
    // More than that is an end of the transcript: there is nowhere to go.
    return Math.abs(left) <= 1 ? left : 0;
  }

  /** Moves the view down the transcript by `delta` px, or up when negative. */
  shift(delta: number): void {
    if (this.motion.active) {
      this.owe(this.owed - delta);
      // A wheel against the shortened end: nothing under way to protect, and the
      // rest of the transcript is out of reach until it is given back.
      if (this.dom.scroller.scrollTop >= 0 && !this.motion.byTouch) this.settle();
      return;
    }
    this.write(this.dom.scroller.scrollTop + delta);
  }

  /** The rows drop a translation of `offset` px: the view moves by as much in its place. */
  absorb(offset: number): void {
    this.shift(-offset);
    if (this.held) this.held.anchor = refreshAnchor(this.dom.scroller, this.held.anchor);
  }

  /** The reader scrolled: no further than the last row, whatever room is left under it. */
  stopAtEnd(): void {
    if (this.owed < 0) this.owe(this.owed);
  }

  /**
   * Takes `px` off the content's end; adds room there when negative, which rows
   * that prove shorter than estimated leave. Never so much that the view shows
   * past the end.
   */
  private owe(px: number): void {
    this.owed = Math.max(px, Math.min(0, this.scrolledTop));
    this.dom.content.style.marginBottom = this.owed === 0 ? "" : `${-this.owed}px`;
  }

  /**
   * Ends the momentum of the reader's last fling, which would carry the view on
   * from where it is about to be put. Taking the scroller's scrolling away for
   * a frame is the only way to: iOS overwrites the offset until it dies down.
   */
  halt(): void {
    if (!this.motion.coasting) return;
    this.motion.stop();
    const { style } = this.dom.scroller;
    style.overflowY = "hidden";
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        style.overflowY = "";
      });
    });
  }

  /** Puts the view `distance` px from the end of the content. */
  moveTo(distance: number): void {
    this.owed = 0;
    this.dom.content.style.marginBottom = "";
    this.write(Math.min(0, -distance) || 0);
  }

  /** Turns what is owed into scroll offset: the view does not move. */
  settle(): void {
    if (this.owed !== 0) this.moveTo(this.distanceToEnd);
  }

  /** The rest that could not be taken while the tab was hidden. */
  catchUp(): void {
    if (this.restDue) this.rest();
  }

  private rest(): void {
    this.restDue = this.hidden;
    if (this.restDue) return;
    this.settle();
    this.onRest();
  }

  dispose(): void {
    this.motion.stop();
    this.dom.content.style.marginBottom = "";
  }

  private write(top: number): void {
    const { scroller } = this.dom;
    if (Math.abs(scroller.scrollTop - top) >= DRIFT_EPSILON_PX) {
      scroller.scrollTop = top;
      this.writtenTop = scroller.scrollTop;
    }
    this.scrolledTop = scroller.scrollTop;
  }
}
