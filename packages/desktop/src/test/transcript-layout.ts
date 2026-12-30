import { vi } from "vitest";
import { act } from "@/test-utils";
import { FakeAnimations } from "./fake-animations";

/**
 * The layout of a transcript (`TranscriptList`) for tests: a reversed column of
 * a fixed height whose rows have the heights a test gives them, delivering
 * scroll and resize notifications as a browser does within a frame. Rows are
 * looked up by `data-row-key`; an element with `data-test-height` stands inside
 * its row, stacked with its siblings.
 */
export class TranscriptLayout {
  readonly rowHeights = new Map<string, number>();
  view = 600;
  footer = 40;
  /** Every raw write of the scroll offset. */
  readonly writes: number[] = [];
  /** Its tab is not shown (`display: none`): nothing has a layout, and nothing scrolls. */
  hidden = false;
  readonly animations = new FakeAnimations(() => performance.now());
  private top = 0;
  /** The offset was written: the browser says so in the next frame. */
  private written = false;
  /** Where a smooth scroll under way ends. */
  private smooth: number | null = null;
  private readonly observers = new Set<FakeResizeObserver>();
  private readonly frames = new Map<number, FrameRequestCallback>();
  private frameId = 0;

  constructor(private readonly defaultRowHeight = 100) {}

  install(): void {
    const layout = this;
    this.animations.install();
    vi.stubGlobal(
      "ResizeObserver",
      class extends FakeResizeObserver {
        constructor(callback: ResizeObserverCallback) {
          super(callback, layout);
          layout.observers.add(this);
        }
      },
    );
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      this.frameId += 1;
      this.frames.set(this.frameId, callback);
      return this.frameId;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => this.frames.delete(id));
    const isScroller = (element: Element): boolean =>
      element.hasAttribute("data-transcript-scroller");
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return isScroller(this) ? layout.heightOf(this) : 0;
    });
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
      return isScroller(this) && !layout.hidden ? layout.view + layout.reach() : 0;
    });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return layout.heightOf(this);
    });
    vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) {
      return isScroller(this) && !layout.hidden ? layout.offset : 0;
    });
    vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (
      this: Element,
      value: number,
    ) {
      if (!isScroller(this) || layout.hidden) return;
      layout.writes.push(value);
      layout.smooth = null;
      const before = layout.top;
      layout.moveTo(value);
      layout.written ||= layout.top !== before;
    });
    Element.prototype.scrollTo = function (this: Element, options?: ScrollToOptions | number) {
      if (isScroller(this) && typeof options === "object") layout.smooth = options.top ?? null;
    };
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      return layout.rectOf(this);
    });
  }

  get scroller(): HTMLElement {
    const scroller = document.querySelector<HTMLElement>("[data-transcript-scroller]");
    if (!scroller) throw new Error("no transcript is mounted");
    return scroller;
  }

  row(key: string): HTMLElement | null {
    return this.scroller.querySelector<HTMLElement>(`[data-row-key="${key}"]`);
  }

  /** How far down the rows are held by a glide. */
  glide(): number {
    const list = this.scroller.querySelector(".transcript-rows");
    return list ? this.animations.translateY(list) : 0;
  }

  /** Where a mounted row's top is on screen. */
  topOf(element: HTMLElement | null): number {
    if (!element) throw new Error("the row is not mounted");
    return this.rectOf(element).top;
  }

  /** The scroll offset. Layout keeps it within reach: content too short for it moves it, not the rows. */
  get offset(): number {
    if (this.hidden) return this.top;
    const before = this.top;
    this.moveTo(before);
    this.written ||= this.top !== before;
    return this.top;
  }

  /** The reader scrolls by `delta` px (up when negative): the offset moves, then a frame runs. */
  scroll(delta: number): void {
    act(() => {
      this.smooth = null;
      this.moveTo(this.top + delta);
      this.written = false;
      this.scroller.dispatchEvent(new Event("scroll"));
    });
    this.frame();
  }

  /** The offset moves by `delta` px ahead of its `scroll` event, as it does on iOS. */
  drift(delta: number): void {
    this.moveTo(this.top + delta);
    this.written = true;
  }

  /**
   * The transcript's elements go to another pane, `shorter` px less high: out of
   * the document their offset is lost, with no `scroll` event to say so.
   */
  moveScroller(shorter = 0): void {
    const { scroller } = this;
    const { parentElement } = scroller;
    act(() => {
      scroller.remove();
      this.top = 0;
      parentElement?.append(scroller);
      this.view -= shorter;
    });
    this.frame();
  }

  /** One frame: scroll events, animation callbacks, then the resizes since the last one. */
  frame(): void {
    act(() => {
      if (this.written && !this.hidden) this.scroller.dispatchEvent(new Event("scroll"));
      this.written = false;
      this.stepSmoothScroll();
      const due = [...this.frames.values()];
      this.frames.clear();
      for (const callback of due) callback(performance.now());
    });
    for (let pass = 0; pass < 4; pass += 1) {
      let delivered = false;
      act(() => {
        for (const observer of this.observers) delivered = observer.deliver() || delivered;
      });
      if (!delivered) return;
    }
  }

  run(count: number): void {
    for (let index = 0; index < count; index += 1) this.frame();
  }

  /** A smooth scroll covers half of what is left of it in a frame. */
  private stepSmoothScroll(): void {
    if (this.smooth === null || this.hidden) return;
    const left = this.smooth - this.top;
    if (Math.abs(left) < 2) {
      this.moveTo(this.smooth);
      this.smooth = null;
    } else this.moveTo(this.top + left / 2);
    this.scroller.dispatchEvent(new Event("scroll"));
  }

  heightOf(element: Element): number {
    if (this.hidden) return 0;
    if (element.hasAttribute("data-transcript-scroller")) return this.view;
    const key = element.getAttribute("data-row-key");
    if (key !== null) {
      const parts = [...element.querySelectorAll("[data-test-height]")];
      if (parts.length > 0) return parts.reduce((sum, part) => sum + this.heightOf(part), 0);
      return this.rowHeights.get(key) ?? this.defaultRowHeight;
    }
    const own = element.getAttribute("data-test-height");
    if (own !== null) return Number(own);
    if (element.parentElement?.classList.contains("transcript-rows")) {
      return element instanceof HTMLElement ? parseFloat(element.style.height) || 0 : 0;
    }
    if (element.classList.contains("transcript-rows")) {
      return [...element.children].reduce((sum, child) => sum + this.heightOf(child), 0);
    }
    return this.isFooter(element) ? this.footer : 0;
  }

  private isFooter(element: Element): boolean {
    return element.previousElementSibling?.classList.contains("transcript-rows-clip") ?? false;
  }

  private contentHeight(): number {
    const list = this.scroller.querySelector(".transcript-rows");
    return (list ? this.heightOf(list) : 0) + this.footer;
  }

  /** A negative bottom margin takes the content's end out of reach. */
  private margin(): number {
    const content = this.scroller.firstElementChild;
    return content instanceof HTMLElement ? parseFloat(content.style.marginBottom) || 0 : 0;
  }

  /** How far up the scroller can go. */
  private reach(): number {
    return Math.max(0, this.contentHeight() + this.margin() - this.view);
  }

  private moveTo(top: number): void {
    this.top = Math.min(0, Math.max(-this.reach(), top)) || 0;
  }

  private rectOf(element: Element): DOMRect {
    if (this.hidden) return rect(0, 0);
    if (element.hasAttribute("data-transcript-scroller")) return rect(0, this.view);
    const list = this.scroller.querySelector(".transcript-rows");
    if (!list?.contains(element)) return rect(0, 0);
    // From the end: the content's bottom edge sits below the view by what is
    // scrolled past, plus what its margin hides.
    let bottom = this.view - this.offset - this.margin() - this.footer;
    bottom += this.animations.translateY(list);
    const row = element.closest("[data-row-key]") ?? element;
    for (let next = row.nextElementSibling; next; next = next.nextElementSibling) {
      bottom -= this.heightOf(next);
    }
    let top = bottom - this.heightOf(row);
    if (row === element) return rect(top, this.heightOf(row));
    // A part of the row, or a box around some of them.
    let start: number | null = null;
    for (const part of row.querySelectorAll("[data-test-height]")) {
      if (element.contains(part)) start ??= top;
      else if (start !== null) break;
      top += this.heightOf(part);
    }
    return start === null ? rect(top, 0) : rect(start, top - start);
  }
}

function rect(top: number, height: number): DOMRect {
  return new DOMRect(0, top, 800, height);
}

class FakeResizeObserver {
  private readonly sizes = new Map<Element, number>();

  constructor(
    private readonly callback: ResizeObserverCallback,
    private readonly layout: TranscriptLayout,
  ) {}

  observe(element: Element): void {
    this.sizes.set(element, -1);
  }

  unobserve(element: Element): void {
    this.sizes.delete(element);
  }

  disconnect(): void {
    this.sizes.clear();
  }

  /** Reports the elements whose height changed; false when none did. */
  deliver(): boolean {
    const entries: ResizeObserverEntry[] = [];
    for (const [target, last] of this.sizes) {
      const height = this.layout.heightOf(target);
      if (height === last) continue;
      this.sizes.set(target, height);
      const size = [{ blockSize: height, inlineSize: 800 }];
      entries.push({
        target,
        borderBoxSize: size,
        contentBoxSize: size,
        devicePixelContentBoxSize: size,
        contentRect: rect(0, height),
      });
    }
    if (entries.length > 0) this.callback(entries, this as unknown as ResizeObserver);
    return entries.length > 0;
  }
}
