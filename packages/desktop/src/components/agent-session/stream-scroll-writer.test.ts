// @vitest-environment happy-dom
import type { VirtuosoHandle } from "react-virtuoso";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { suppressAutoScrollPin } from "@/lib/agent-scroll-suppression";
import { popResize, pushResize } from "@/lib/resize-coordinator";
import { StreamScrollWriter, streamScrollWriterFor } from "./stream-scroll-writer";

const isIosMock = vi.fn(() => false);
vi.mock("@/lib/is-ios", () => ({ isIos: () => isIosMock() }));

function scrollerWith({ scrollTop = 0, scrollHeight = 2000, clientHeight = 400 } = {}) {
  const scroller = document.createElement("div");
  const writes: number[] = [];
  let top = scrollTop;
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (next: number) => {
      writes.push(next);
      top = next;
    },
  });
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => scrollHeight });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => clientHeight });
  return { scroller, writes };
}

/** Gives `scroller` Virtuoso's item list holding one row; returns the row. */
function withRow(scroller: HTMLElement): HTMLElement {
  const list = document.createElement("div");
  list.setAttribute("data-testid", "virtuoso-item-list");
  scroller.appendChild(list);
  return list.appendChild(document.createElement("div"));
}

function ownedWriter(following: boolean, { liveOutput = true } = {}) {
  const owner = { following, liveOutput, prepareJump: vi.fn() };
  owner.prepareJump.mockImplementation(() => {
    owner.following = false;
  });
  const writer = new StreamScrollWriter({
    isFollowing: () => owner.following,
    isLiveOutput: () => owner.liveOutput,
    prepareJump: owner.prepareJump,
  });
  return { writer, owner };
}

describe("StreamScrollWriter", () => {
  beforeEach(() => isIosMock.mockReturnValue(false));
  afterEach(() => vi.restoreAllMocks());

  it("pins to the bottom only while bottom-stick holds, and only when not there yet", () => {
    const { scroller, writes } = scrollerWith({ scrollTop: 100 });
    const { writer, owner } = ownedWriter(true);
    writer.attach(scroller);

    expect(writer.pinToBottom()).toBe(true);
    expect(writer.pinToBottom()).toBe(false);
    expect(writes).toEqual([1600]);

    owner.following = false;
    scroller.scrollTop = 0;
    expect(writer.pinToBottom()).toBe(false);
    expect(writes).toEqual([1600, 0]);
  });

  it("never writes raw follow, anchor or jump offsets on iOS; a search reveal still lands", () => {
    isIosMock.mockReturnValue(true);
    const { scroller, writes } = scrollerWith({ scrollTop: 100 });
    const { writer } = ownedWriter(true);
    writer.attach(scroller);

    expect(writer.pinToBottom()).toBe(false);
    expect(writer.scrollBy("keep-anchor", 40)).toBe(false);
    expect(writer.scrollBy("jump", 40)).toBe(false);
    expect(writer.glideTo(500)).toBe(false);
    expect(writes).toEqual([]);

    expect(writer.scrollBy("reveal", 40)).toBe(true);
    expect(writes).toEqual([140]);
  });

  it("releases bottom-stick before a jump or reveal moves the view", () => {
    const { scroller } = scrollerWith({ scrollTop: 1600 });
    const { writer, owner } = ownedWriter(true);
    writer.attach(scroller);

    writer.scrollBy("reveal", -300);
    expect(owner.prepareJump).toHaveBeenCalledTimes(1);
    // The next streamed chunk's pin no longer pulls the match away.
    expect(writer.pinToBottom()).toBe(false);
    expect(scroller.scrollTop).toBe(1300);

    const virtuoso = { scrollToIndex: vi.fn() } as unknown as VirtuosoHandle;
    owner.following = true;
    writer.scrollToIndex(virtuoso, "jump", { index: 3, align: "start" });
    expect(owner.prepareJump).toHaveBeenCalledTimes(2);
    expect(virtuoso.scrollToIndex).toHaveBeenCalledWith({ index: 3, align: "start" });
  });

  it("hands back what a reveal suspended, for a row about to change height", () => {
    const { scroller } = scrollerWith({ scrollTop: 1600 });
    const { writer, owner } = ownedWriter(true);
    const release = vi.fn();
    owner.prepareJump.mockImplementation(() => release);
    writer.attach(scroller);

    const holdRows = writer.revealBeforeResize(-300);
    expect(scroller.scrollTop).toBe(1300);
    expect(release).not.toHaveBeenCalled();
    holdRows?.();
    expect(release).toHaveBeenCalledTimes(1);

    // Not following: the anchor guard is at work already, nothing to release.
    owner.following = false;
    expect(writer.revealBeforeResize(-300)).not.toBeNull();
    expect(owner.prepareJump).toHaveBeenCalledTimes(1);
    expect(writer.revealBeforeResize(0)).toBeNull();
  });

  it("keeps anchor compensation from touching bottom-stick", () => {
    const { scroller, writes } = scrollerWith({ scrollTop: 500 });
    const { writer, owner } = ownedWriter(true);
    writer.attach(scroller);

    expect(writer.scrollBy("keep-anchor", 25)).toBe(true);
    expect(writes).toEqual([525]);
    expect(owner.prepareJump).not.toHaveBeenCalled();
  });

  it("refuses a bottom index scroll once the reader has left the bottom", () => {
    const { scroller } = scrollerWith();
    const { writer } = ownedWriter(false);
    writer.attach(scroller);
    const virtuoso = { scrollToIndex: vi.fn() } as unknown as VirtuosoHandle;

    expect(writer.scrollToIndex(virtuoso, "follow-bottom", { index: "LAST", align: "end" })).toBe(
      false,
    );
    expect(virtuoso.scrollToIndex).not.toHaveBeenCalled();
  });

  it("hands Virtuoso's scrollBy to the arbiter, natively when it declines", () => {
    const native = vi.spyOn(Element.prototype, "scrollBy").mockImplementation(() => {});
    const { scroller } = scrollerWith();
    const writer = new StreamScrollWriter();
    writer.attach(scroller);
    const arbiter = vi.fn((top: number) => top > 0);
    writer.setCompensationArbiter(arbiter);

    scroller.scrollBy({ top: 30 });
    scroller.scrollBy(0, -20);
    expect(arbiter.mock.calls).toEqual([[30], [-20]]);
    expect(native).toHaveBeenCalledTimes(1);

    writer.detach();
    expect(Object.hasOwn(scroller, "scrollBy")).toBe(false);
  });

  it("follows growth with a glide: pinned at once, the rows held back and released", () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    const { scroller, writes } = scrollerWith({ scrollTop: 1568 });
    const row = withRow(scroller);
    const { writer } = ownedWriter(true);
    writer.attach(scroller);

    expect(writer.followBottom()).toBe(true);
    expect(writes).toEqual([1600]);
    expect(row.style.transform).toContain("32px");

    // Bottom-stick lets go mid-glide: the rows stay where the reader sees them.
    writer.releaseFollow();
    expect(row.style.transform).toBe("");
    expect(scroller.scrollTop).toBe(1568);
  });

  it("pins growth that is not the agent's live output without a glide", () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    const { scroller, writes } = scrollerWith({ scrollTop: 1568 });
    const row = withRow(scroller);
    // An image decoding in the last message of an idle conversation.
    const { writer } = ownedWriter(true, { liveOutput: false });
    writer.attach(scroller);

    expect(writer.followBottom()).toBe(true);
    expect(writes).toEqual([1600]);
    expect(row.style.transform).toBe("");
  });

  it("does not glide a list laid out unpainted behind the opening preview", () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    const { scroller, writes } = scrollerWith({ scrollTop: 1568 });
    scroller.style.visibility = "hidden";
    const row = withRow(scroller);
    document.body.appendChild(scroller);
    try {
      const { writer } = ownedWriter(true);
      writer.attach(scroller);

      expect(writer.followBottom()).toBe(true);
      expect(writes).toEqual([1600]);
      // Shown mid-glide, the rows would slide up under the reader's eyes.
      expect(row.style.transform).toBe("");
    } finally {
      scroller.remove();
    }
  });

  it("follows growth without a glide when animations are off", () => {
    document.documentElement.dataset.animations = "off";
    try {
      const { scroller, writes } = scrollerWith({ scrollTop: 1568 });
      const row = withRow(scroller);
      const { writer } = ownedWriter(true);
      writer.attach(scroller);

      expect(writer.followBottom()).toBe(true);
      expect(writes).toEqual([1600]);
      expect(row.style.transform).toBe("");
    } finally {
      delete document.documentElement.dataset.animations;
    }
  });

  it("answers Virtuoso's scrollBy with the bottom pin while following", () => {
    const native = vi.spyOn(Element.prototype, "scrollBy").mockImplementation(() => {});
    const { scroller, writes } = scrollerWith({ scrollTop: 1600 });
    const { writer, owner } = ownedWriter(true);
    writer.attach(scroller);

    // A streaming row taller than the viewport grew: Virtuoso would move the
    // view as if anchored to the top. The bottom already holds.
    scroller.scrollBy({ top: 88 });
    expect(native).not.toHaveBeenCalled();
    expect(writes).toEqual([]);

    owner.following = false;
    scroller.scrollBy({ top: 88 });
    expect(native).toHaveBeenCalledOnce();
  });

  it("leaves Virtuoso's scrollBy native while bottom pins stand down", () => {
    const native = vi.spyOn(Element.prototype, "scrollBy").mockImplementation(() => {});
    const { scroller, writes } = scrollerWith({ scrollTop: 1500 });
    const { writer } = ownedWriter(true);
    writer.attach(scroller);

    // A recap toggle animating its height: the reader's view must not move.
    vi.spyOn(Date, "now").mockReturnValue(0);
    suppressAutoScrollPin(1_000);
    scroller.scrollBy({ top: -40 });
    vi.mocked(Date.now).mockRestore();
    // A split-pane drag: the resize coordinator owns scroll.
    pushResize();
    try {
      scroller.scrollBy({ top: -40 });
    } finally {
      popResize();
    }

    expect(native).toHaveBeenCalledTimes(2);
    expect(writes).toEqual([]);
  });

  it("is found from the scroller element, and a detached one shadows nothing", () => {
    const { scroller } = scrollerWith();
    const { writer } = ownedWriter(false);
    writer.attach(scroller);
    expect(streamScrollWriterFor(scroller)).toBe(writer);
    writer.detach();

    const detached = streamScrollWriterFor(scroller);
    expect(detached).not.toBe(writer);
    expect(Object.hasOwn(scroller, "scrollBy")).toBe(false);
    expect(detached.scrollBy("jump", 10)).toBe(true);
  });

  // The stream's scroll listener tells its own scrolls from the reader's by
  // where the writes since the previous event left the offset.
  it("reports where its writes left the offset, once", () => {
    const { scroller } = scrollerWith({ scrollTop: 100 });
    const { writer, owner } = ownedWriter(true);
    writer.attach(scroller);
    expect(writer.takeExpectedTop()).toBeNull();

    writer.pinToBottom();
    expect(writer.takeExpectedTop()).toBe(1600);
    expect(writer.takeExpectedTop()).toBeNull();

    // Already at the bottom: no write, nothing to report.
    writer.followBottom();
    expect(writer.takeExpectedTop()).toBeNull();

    owner.following = false;
    writer.scrollBy("keep-anchor", -300);
    writer.scrollBy("keep-anchor", -50);
    expect(writer.takeExpectedTop()).toBe(1250);
    writer.detach();
  });

  it("reports where Virtuoso's own scrolls left the offset", () => {
    const { scroller } = scrollerWith({ scrollTop: 1000 });
    vi.spyOn(Element.prototype, "scrollBy").mockImplementation(function (
      this: Element,
      options?: ScrollToOptions | number,
    ) {
      if (typeof options === "object") this.scrollTop += options.top ?? 0;
    });
    vi.spyOn(HTMLElement.prototype, "scrollTo").mockImplementation(function (
      this: HTMLElement,
      options?: ScrollToOptions | number,
    ) {
      if (typeof options === "object") this.scrollTop = options.top ?? 0;
    });
    const { writer } = ownedWriter(false);
    writer.attach(scroller);

    // An index scroll and its retries.
    scroller.scrollTo({ top: 900 });
    expect(writer.takeExpectedTop()).toBe(900);
    // Resize compensation the arbiter (none here) leaves native.
    scroller.scrollBy({ top: -40 });
    expect(writer.takeExpectedTop()).toBe(860);
    writer.detach();
    expect(writer.takeExpectedTop()).toBeNull();
  });

  // A shorter transcript moves a view at its end up with it: no write, but
  // the stream's doing, so the scroll event that reports it is expected.
  it("reports where the browser clamped the offset to a shorter range", () => {
    const { scroller } = scrollerWith({ scrollTop: 1600 });
    const { writer } = ownedWriter(true);
    writer.attach(scroller);

    scroller.scrollTop = 1400;
    writer.noteClamp();
    expect(writer.takeExpectedTop()).toBe(1400);

    writer.detach();
    writer.noteClamp();
    expect(writer.takeExpectedTop()).toBeNull();
  });

  it("leaves the attached writer's scrollBy in place when a detached one lets go", () => {
    const { scroller } = scrollerWith();
    const { writer } = ownedWriter(false);
    const stray = new StreamScrollWriter(undefined, scroller);
    writer.attach(scroller);
    stray.detach();
    expect(Object.hasOwn(scroller, "scrollBy")).toBe(true);
    expect(streamScrollWriterFor(scroller)).toBe(writer);
    writer.detach();
  });
});
