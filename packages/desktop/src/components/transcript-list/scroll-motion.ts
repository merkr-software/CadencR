/** Quiet time after the last scroll before the view counts as at rest. */
const REST_MS = 120;

/**
 * Whether the reader is moving the view: a finger on it, or a scroll (its
 * momentum included) that is not over. While they are, the scroll offset is
 * theirs: iOS scrolls on another thread and drops or delays an offset written
 * meanwhile, which shows as a jump.
 */
export class ScrollMotion {
  private touching = false;
  /** The scroll under way started from a finger: once released, momentum carries it. */
  private flung = false;
  private scrolling = false;
  private restTimer: ReturnType<typeof setTimeout> | null = null;
  private restFrame = 0;

  /** `onRest` runs once the view comes to rest. */
  constructor(private readonly onRest: () => void) {}

  get active(): boolean {
    return this.touching || this.scrolling;
  }

  /** Whether a finger moves the view, or the momentum it left. */
  get byTouch(): boolean {
    return this.flung && this.active;
  }

  /** Whether momentum moves the view, with no finger on it. */
  get coasting(): boolean {
    return this.byTouch && !this.touching;
  }

  /** A scroll that was not the transcript's own. */
  scrolled(): void {
    this.scrolling = true;
    this.waitForRest();
  }

  readonly onTouchStart = (event: TouchEvent): void => {
    this.touching = true;
    this.flung = true;
    // Listened to on the touched node: a row replaced under the finger takes
    // its `touchend` with it, and the scroller never hears of it.
    const { target } = event;
    if (!target) return;
    const release = (end: Event): void => {
      if (end instanceof TouchEvent && end.touches.length > 0) return;
      target.removeEventListener("touchend", release);
      target.removeEventListener("touchcancel", release);
      this.touching = false;
      this.waitForRest();
    };
    target.addEventListener("touchend", release, { passive: true });
    target.addEventListener("touchcancel", release, { passive: true });
  };

  stop(): void {
    this.cancelRest();
    this.touching = false;
    this.flung = false;
    this.scrolling = false;
  }

  private cancelRest(): void {
    if (this.restTimer !== null) clearTimeout(this.restTimer);
    this.restTimer = null;
    cancelAnimationFrame(this.restFrame);
  }

  private waitForRest(): void {
    this.cancelRest();
    this.restTimer = setTimeout(() => {
      this.restTimer = null;
      // Rows that took long to mount held back the scroll's next event, which
      // comes before the callbacks of its frame: heard, it puts the rest off.
      this.restFrame = requestAnimationFrame(() => {
        if (this.touching) return;
        this.scrolling = false;
        this.flung = false;
        this.onRest();
      });
    }, REST_MS);
  }
}
