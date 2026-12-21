import type { FlatIndexLocationWithAlign, VirtuosoHandle } from "react-virtuoso";
import { bottomPinsStandDown } from "@/lib/agent-scroll-suppression";
import { animationsDisabled } from "@/lib/animations/animations-disabled";
import { isIos } from "@/lib/is-ios";
import { pinToBottom } from "@/lib/scroll-pin";
import { StreamFollowGlide } from "./stream-follow-glide";

/**
 * Why the agent stream's scroll position is being moved.
 *
 * - `follow-bottom`: keep the newest output in view while bottom-stick holds.
 * - `keep-anchor`: absorb height drift above the reader, so what they read
 *   stays put (`ScrollAnchorGuard`). The view does not visibly move.
 * - `jump`: bring a message to the top (prompt rail, composer's agent list).
 * - `reveal`: bring a search match, or the top of a reply just folded, into view.
 * - `resize-anchor`: put the reader's row back where it was once a viewport
 *   resize (rotation, fold) settled (`observeResizeSettle`).
 * - `wheel`: the reader's own wheel, turned over the prompt rail beside the
 *   scroller and handed on to it (`forwardWheel`).
 */
export type StreamScrollIntent =
  | "follow-bottom"
  | "keep-anchor"
  | "jump"
  | "reveal"
  | "resize-anchor"
  | "wheel";

/**
 * Raw `scrollTop` writes allowed on iOS. Virtuoso corrects position there
 * through a CSS "deviation" offset, not a direct scroll; a raw write during
 * momentum scrolling fights it and can loop forever (React #185 in the PWA).
 * `followOutput` keeps iOS pinned, and index scrolls go through Virtuoso,
 * which knows its own deviation. A search reveal is one write on a reader's
 * explicit request, never inside momentum, as before this module existed; a
 * resize anchor is one write after a rotation settled, dropped by a touch. A
 * wheel over the rail (an iPad's trackpad) comes in a momentum stream of its own.
 */
const RAW_WRITE_ON_IOS: Readonly<Record<StreamScrollIntent, boolean>> = {
  "follow-bottom": false,
  "keep-anchor": false,
  jump: false,
  reveal: true,
  "resize-anchor": true,
  wheel: false,
};

/**
 * Decides what to do with Virtuoso's own resize/prepend compensation, which
 * reaches the scroller only through `scrollBy`. Returns false to let the
 * native `scrollBy` run unchanged.
 */
export type ScrollCompensationArbiter = (requestedTop: number) => boolean;

interface StreamScrollOwner {
  /** Bottom-stick engaged: only then may `follow-bottom` write. */
  isFollowing: () => boolean;
  /**
   * The agent is at work, writing the transcript: only then does growth
   * glide. Growth while it is idle (a conversation opening and its rows
   * settling, an image decoding, highlighted code) is no motion the reader
   * asked for, and is pinned in place.
   */
  isLiveOutput: () => boolean;
  /**
   * Releases bottom-stick and the anchor guard before a jump or reveal moves
   * the view. The returned release puts the guard back before the reader's
   * next input.
   */
  prepareJump: () => () => void;
}

const NOTHING_HELD = (): void => {};

const DETACHED_OWNER: StreamScrollOwner = {
  isFollowing: () => false,
  isLiveOutput: () => false,
  prepareJump: () => NOTHING_HELD,
};

const writers = new WeakMap<HTMLElement, StreamScrollWriter>();

/** The vertical component of a `scrollBy` call, in either of its signatures. */
function scrollByTop(args: unknown[]): number {
  const [first, second] = args;
  if (typeof first === "number") return typeof second === "number" ? second : 0;
  if (typeof first !== "object" || first === null) return 0;
  const { top } = first as ScrollToOptions;
  return typeof top === "number" ? top : 0;
}

/**
 * The one place that moves the agent stream's scroll position. Every write
 * names its intent, so the platform and ownership rules live here instead of
 * at each call site: bottom pinning only while bottom-stick holds and never as
 * a raw write on iOS, anchor compensation never on iOS, a jump or reveal
 * releasing bottom-stick before it moves the view (otherwise the next streamed
 * chunk pins it straight back). Virtuoso's own `scrollBy` compensation is
 * intercepted here and handed to the arbiter the anchor guard registers.
 */
/**
 * How long Virtuoso keeps re-aiming an index scroll: until 1,200 ms after it,
 * each list change re-scrolls to the same *index* (react-virtuoso's
 * `scrollToIndex` retry), and each retry re-arms that window. Rows inserted
 * above meanwhile shift what that index holds, and the view lands on another
 * row. Every such scroll reaches the scroller through `scrollTo`.
 */
const INDEX_SCROLL_RETRY_MS = 1250;

export class StreamScrollWriter {
  private arbiter: ScrollCompensationArbiter | null = null;
  private lastIndexScrollAt = Number.NEGATIVE_INFINITY;
  /** When a jump or reveal last took the viewport (`performance.now()`). */
  private lastJumpAt = Number.NEGATIVE_INFINITY;
  /** Non-iOS only, like every raw follow write. */
  private glide: StreamFollowGlide | null = null;
  /**
   * Where the stream last left the scroll offset — a write, or the browser
   * clamping it to a shorter range (`noteClamp`) — until a `scroll` event
   * takes it.
   */
  private expectedTop: number | null = null;

  constructor(
    private readonly owner: StreamScrollOwner = DETACHED_OWNER,
    /** Set by `attach`; given directly only to a detached writer. */
    private scroller: HTMLElement | null = null,
  ) {}

  attach(scroller: HTMLElement): void {
    this.detach();
    this.scroller = scroller;
    writers.set(scroller, this);
    // Virtuoso's index scrolls and their retries land through `scrollTo`: noted,
    // then passed through untouched, on every platform.
    Object.defineProperty(scroller, "scrollTo", {
      configurable: true,
      writable: true,
      value: (...args: unknown[]): void => {
        this.lastIndexScrollAt = performance.now();
        Reflect.apply(HTMLElement.prototype.scrollTo, scroller, args);
        this.noteWrite(scroller);
      },
    });
    // Virtuoso compensates resizes and prepends through `scrollBy` only; an
    // own property shadows the prototype method. iOS keeps Virtuoso's
    // deviation-based correction untouched: no anchor guard runs there.
    if (isIos()) return;
    this.glide = new StreamFollowGlide(scroller);
    Object.defineProperty(scroller, "scrollBy", {
      configurable: true,
      writable: true,
      value: (...args: unknown[]): void => this.virtuosoScrollBy(scroller, args),
    });
  }

  detach(): void {
    const scroller = this.scroller;
    if (!scroller) return;
    this.glide?.stop();
    this.glide = null;
    // Only the writer attached to the scroller owns its `scrollBy` shadow; a
    // detached writer (`streamScrollWriterFor`) never installed one.
    if (writers.get(scroller) === this) {
      Reflect.deleteProperty(scroller, "scrollBy");
      Reflect.deleteProperty(scroller, "scrollTo");
      writers.delete(scroller);
    }
    this.scroller = null;
    this.arbiter = null;
    this.expectedTop = null;
  }

  /** Routes Virtuoso's `scrollBy` compensation through the anchor guard. */
  setCompensationArbiter(arbiter: ScrollCompensationArbiter | null): void {
    this.arbiter = arbiter;
  }

  /** Whether a raw write of this intent may happen now. */
  canWrite(intent: StreamScrollIntent): boolean {
    if (!this.scroller) return false;
    if (isIos() && !RAW_WRITE_ON_IOS[intent]) return false;
    return intent !== "follow-bottom" || this.owner.isFollowing();
  }

  /** Scroll to the bottom while bottom-stick holds; idempotent (see `pinToBottom`). */
  pinToBottom(): boolean {
    const scroller = this.scroller;
    if (!scroller || !this.canWrite("follow-bottom") || !pinToBottom(scroller)) return false;
    this.noteWrite(scroller);
    return true;
  }

  /**
   * Follows new output to the bottom while bottom-stick holds. The pin is
   * immediate, so layout always sees the settled position; with animations on,
   * growth while the agent is at work then glides up to it instead of jumping
   * (`StreamFollowGlide`). Other growth is pinned without a glide, and a glide
   * already under way carries on. Returns whether it wrote.
   */
  followBottom(): boolean {
    const scroller = this.scroller;
    if (!scroller || !this.canWrite("follow-bottom")) return false;
    const before = scroller.scrollTop;
    if (!pinToBottom(scroller)) return false;
    const after = this.noteWrite(scroller);
    if (animationsDisabled()) this.glide?.stop();
    else if (this.owner.isLiveOutput()) this.glide?.absorb(after - before);
    return true;
  }

  /** Drops a glide in flight: the next view (another conversation) starts settled. */
  stopFollowGlide(): void {
    this.glide?.stop();
  }

  /**
   * Bottom-stick let go: a glide still in flight becomes scroll offset, so the
   * rows stay exactly where the reader sees them and nothing else owns the
   * item list's transform when the anchor guard takes over.
   */
  releaseFollow(): void {
    const rest = this.glide?.release() ?? 0;
    if (rest > 0) this.scrollBy("keep-anchor", -rest);
  }

  /** Moves the offset by `delta` px. Returns whether it wrote. */
  scrollBy(intent: Exclude<StreamScrollIntent, "follow-bottom">, delta: number): boolean {
    const scroller = this.scroller;
    if (!scroller || delta === 0 || !this.canWrite(intent)) return false;
    this.takeViewport(intent);
    scroller.scrollTop += delta;
    this.noteWrite(scroller);
    return true;
  }

  /**
   * Brings a row into view that is about to change height. Returns null when
   * nothing may move, else what to call on the next frame, right before that
   * change: the anchor guard then holds the rows the reveal put on screen,
   * whether or not the view was following the bottom.
   */
  revealBeforeResize(delta: number): (() => void) | null {
    const scroller = this.scroller;
    if (!scroller || delta === 0 || !this.canWrite("reveal")) return null;
    const holdRows = this.takeViewport("reveal");
    scroller.scrollTop += delta;
    this.noteWrite(scroller);
    return holdRows;
  }

  /** Glides to `top` (a nearby jump target). Returns whether it started. */
  glideTo(top: number): boolean {
    const scroller = this.scroller;
    if (!scroller || !this.canWrite("jump")) return false;
    this.takeViewport("jump");
    scroller.scrollTo({ top, behavior: "smooth" });
    return true;
  }

  /** An index scroll through Virtuoso, which owns its platform corrections. */
  scrollToIndex(
    virtuoso: VirtuosoHandle | null,
    intent: StreamScrollIntent,
    location: FlatIndexLocationWithAlign,
  ): boolean {
    if (!virtuoso) return false;
    if (intent === "follow-bottom" && !this.owner.isFollowing()) return false;
    this.takeViewport(intent);
    this.lastIndexScrollAt = performance.now();
    virtuoso.scrollToIndex(location);
    return true;
  }

  /**
   * Milliseconds until Virtuoso stops re-aiming the last index scroll or its
   * latest retry (see `INDEX_SCROLL_RETRY_MS`); 0 once it has. Rows must not be
   * inserted above the view before then.
   */
  indexScrollSettlesIn(): number {
    return Math.max(0, this.lastIndexScrollAt + INDEX_SCROLL_RETRY_MS - performance.now());
  }

  /**
   * Where the stream left the scroll offset since the previous call, or null
   * if it did not move it. The stream's `scroll` listener takes it on every
   * event: every scroll the stream makes goes through this writer, Virtuoso's
   * own `scrollTo` and `scrollBy` included (off iOS for `scrollBy`), so an
   * event landing anywhere else was not the stream's. Smooth scrolls are the
   * exception: they land over later frames, and only run once bottom-stick
   * let go (`glideTo`).
   */
  takeExpectedTop(): number | null {
    const top = this.expectedTop;
    this.expectedTop = null;
    return top;
  }

  /**
   * The stream's layout changed: if its scroll range shrank, the browser
   * clamped the offset to the new end, a scroll the stream caused without
   * writing it. Noted like a write, so the `scroll` event reporting the clamp
   * is not taken for the reader's, even once the content grew back before the
   * event arrived. Call once layout is up to date: from a `ResizeObserver`
   * callback, which runs after the frame's `scroll` events (any size change
   * will do), or right after reading a shorter height.
   */
  noteClamp(): void {
    if (this.scroller) this.noteWrite(this.scroller);
  }

  /** Whether a jump or reveal took the viewport at or after `since` (`performance.now()`). */
  jumpedSince(since: number): boolean {
    return this.lastJumpAt >= since;
  }

  /**
   * A jump or reveal moves the view away from the bottom: follow lets go first.
   * Returns the release of what that suspended.
   */
  private takeViewport(intent: StreamScrollIntent): () => void {
    if (intent !== "jump" && intent !== "reveal") return NOTHING_HELD;
    this.lastJumpAt = performance.now();
    return this.owner.isFollowing() ? this.owner.prepareJump() : NOTHING_HELD;
  }

  private virtuosoScrollBy(scroller: HTMLElement, args: unknown[]): void {
    if (this.arbiter?.(scrollByTop(args))) return;
    // Bottom-stick owns the viewport. Virtuoso compensates a resize as if the
    // reader were anchored to the top, and a streaming row taller than the
    // viewport counts as "above" it: its growth comes back as a `scrollBy`
    // that overshoots or, clamped, dips the view off the bottom for a frame.
    // The bottom is the only correct place while following — except where
    // every bottom pin stands down: a recap toggle animating its height, and
    // a split-pane drag (the resize coordinator owns scroll then).
    if (this.owner.isFollowing() && !bottomPinsStandDown()) {
      this.followBottom();
      return;
    }
    Reflect.apply(Element.prototype.scrollBy, scroller, args);
    this.noteWrite(scroller);
  }

  /**
   * Read right after the write, which already laid the scroller out (a smooth
   * scroll has not moved yet: see `takeExpectedTop`).
   */
  private noteWrite(scroller: HTMLElement): number {
    this.expectedTop = scroller.scrollTop;
    return this.expectedTop;
  }
}

/**
 * The writer attached to a stream scroller, for code that only holds the
 * element (search, prompt rail). A scroller nobody attached gets a detached
 * writer: the same rules, with no bottom-stick to follow or release.
 */
export function streamScrollWriterFor(scroller: HTMLElement): StreamScrollWriter {
  return writers.get(scroller) ?? new StreamScrollWriter(DETACHED_OWNER, scroller);
}
