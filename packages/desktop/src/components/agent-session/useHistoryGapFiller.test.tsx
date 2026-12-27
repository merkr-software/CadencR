import { renderHook, waitFor, act } from "@/test-utils";
import { describe, expect, it, vi } from "vitest";
import { TranscriptScroll } from "@/components/transcript-list/transcript-scroll";
import type { HistoryGap } from "@/types/agent-stream";
import { useHistoryGapFiller } from "./useHistoryGapFiller";

async function waitForAnimationFrame(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
}

const rect = (top: number, height: number): DOMRect => new DOMRect(0, top, 100, height);

const GAPS: HistoryGap[] = [{ id: "g1", afterId: 10, beforeId: 500 }];
const SHRUNK_GAPS: HistoryGap[] = [{ id: "g1", afterId: 10, beforeId: 400 }];

type FillGap = (gapId: string, direction: "older" | "newer") => Promise<void>;

interface Props {
  conversationKey: string;
  historyGaps?: HistoryGap[];
}

/**
 * A 500 px view whose reader is on the row at its top, with one mounted gap row
 * at `top`. `scroll` tells the filler the view moved.
 */
function renderFiller(
  onFillGap: FillGap,
  { top, hasAbove }: { top: number; hasAbove: boolean } = { top: -300, hasAbove: true },
  { engaged = true, following = false }: { engaged?: boolean; following?: boolean } = {},
) {
  const scroller = document.createElement("div");
  scroller.getBoundingClientRect = () => rect(0, 500);
  const list = scroller.appendChild(document.createElement("div"));
  const reader = list.appendChild(document.createElement("div"));
  reader.getBoundingClientRect = () => rect(0, 200);
  const gap = list.appendChild(document.createElement("div"));
  gap.setAttribute("data-history-gap-id", "g1");
  if (hasAbove) gap.setAttribute("data-history-gap-has-above", "");
  gap.getBoundingClientRect = () => rect(top, 24);

  const transcript = new TranscriptScroll();
  vi.spyOn(transcript, "scroller", "get").mockReturnValue(scroller);
  vi.spyOn(transcript, "readerRow").mockReturnValue(reader);
  Object.assign(transcript, { isFollowing: () => following });

  const hook = renderHook(
    ({ conversationKey, historyGaps = GAPS }: Props) =>
      useHistoryGapFiller({ transcript, conversationKey, historyGaps, onFillGap }),
    { initialProps: { conversationKey: "conversation-a" } as Props },
  );
  // HistoryGapRow registers itself as it mounts.
  act(() => {
    hook.result.current.status.trackRow(gap);
  });
  const scroll = (): void => act(() => hook.result.current.onScroll());
  if (engaged) scroll();
  return { ...hook, scroll, list };
}

describe("useHistoryGapFiller", () => {
  it("fills a mounted gap row above the reader from the reader's side", async () => {
    const onFillGap = vi.fn(async () => {});
    const { scroll } = renderFiller(onFillGap);

    scroll();

    await waitFor(() =>
      expect(onFillGap).toHaveBeenCalledWith("g1", "older", expect.any(Function)),
    );
  });

  it("fills a gap row below the reader downward from the rows above it", async () => {
    const onFillGap = vi.fn(async () => {});
    const { scroll } = renderFiller(onFillGap, { top: 420, hasAbove: true });

    scroll();

    await waitFor(() =>
      expect(onFillGap).toHaveBeenCalledWith("g1", "newer", expect.any(Function)),
    );
  });

  it("fills a gap with nothing loaded above it upward, wherever it sits", async () => {
    const onFillGap = vi.fn(async () => {});
    const { scroll } = renderFiller(onFillGap, { top: 420, hasAbove: false });

    scroll();

    await waitFor(() =>
      expect(onFillGap).toHaveBeenCalledWith("g1", "older", expect.any(Function)),
    );
  });

  it("runs one fill at a time, and keeps filling while the gap row stays mounted", async () => {
    let resolveFill: () => void = () => {};
    const onFillGap = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveFill = resolve;
        }),
    );
    const { result, rerender, scroll } = renderFiller(onFillGap);

    scroll();
    await waitFor(() => expect(onFillGap).toHaveBeenCalledTimes(1));
    expect(result.current.status.fillingGapId).toBe("g1");
    scroll();
    await waitForAnimationFrame();
    expect(onFillGap).toHaveBeenCalledTimes(1);

    // The page shrinks the gap; its row is still mounted, so the next one loads.
    rerender({ conversationKey: "conversation-a", historyGaps: SHRUNK_GAPS });
    act(() => resolveFill());
    await waitFor(() => expect(onFillGap).toHaveBeenCalledTimes(2));
  });

  it("does not refill a gap that a fill left unchanged", async () => {
    const onFillGap = vi.fn(async () => {});
    const { scroll } = renderFiller(onFillGap);

    scroll();
    await waitFor(() => expect(onFillGap).toHaveBeenCalledTimes(1));
    await waitForAnimationFrame();
    await waitForAnimationFrame();
    expect(onFillGap).toHaveBeenCalledTimes(1);
  });

  it("stands down while a prompt's turn loads, and fills once it has", async () => {
    const onFillGap = vi.fn(async () => {});
    const { result, scroll } = renderFiller(onFillGap, undefined, { engaged: false });
    let release = (): void => {};
    act(() => {
      release = result.current.hold();
    });
    scroll();
    await waitForAnimationFrame();
    expect(onFillGap).not.toHaveBeenCalled();

    act(() => release());
    await waitFor(() =>
      expect(onFillGap).toHaveBeenCalledWith("g1", "older", expect.any(Function)),
    );
  });

  it("keeps a newer hold when an older one is released", async () => {
    const onFillGap = vi.fn(async () => {});
    const { result, scroll } = renderFiller(onFillGap, undefined, { engaged: false });
    const releases: Array<() => void> = [];
    act(() => {
      releases.push(result.current.hold(), result.current.hold());
    });
    act(() => releases[0]());
    scroll();
    await waitForAnimationFrame();
    expect(onFillGap).not.toHaveBeenCalled();

    act(() => releases[1]());
    await waitFor(() => expect(onFillGap).toHaveBeenCalledTimes(1));
  });

  it("stops after a failed fill until the reader retries", async () => {
    const onFillGap = vi.fn(async () => {
      throw new Error("Service unavailable");
    });
    const { result, scroll } = renderFiller(onFillGap);

    scroll();
    await waitFor(() =>
      expect(result.current.status.failures.get("g1")).toBe("Service unavailable"),
    );
    scroll();
    await waitForAnimationFrame();
    expect(onFillGap).toHaveBeenCalledTimes(1);

    act(() => result.current.status.retry());
    await waitFor(() => expect(onFillGap).toHaveBeenCalledTimes(2));
  });

  it("tries each gap once while the service fails, instead of alternating between them", async () => {
    const onFillGap = vi.fn(async () => {
      throw new Error("Service unavailable");
    });
    const { result, rerender, list } = renderFiller(onFillGap);
    const second = list.appendChild(document.createElement("div"));
    const gap = second.appendChild(document.createElement("div"));
    gap.setAttribute("data-history-gap-id", "g2");
    gap.getBoundingClientRect = () => rect(450, 24);
    second.getBoundingClientRect = () => rect(450, 24);
    rerender({
      conversationKey: "conversation-a",
      historyGaps: [...GAPS, { id: "g2", afterId: 600, beforeId: 700 }],
    });
    act(() => {
      result.current.status.trackRow(gap);
    });

    await waitFor(() => expect(result.current.status.failures.size).toBe(2));
    for (let frame = 0; frame < 5; frame += 1) await waitForAnimationFrame();
    expect(onFillGap).toHaveBeenCalledTimes(2);
  });

  it("forgets a failure once another load closed its gap", async () => {
    const onFillGap = vi.fn(async () => {
      throw new Error("Service unavailable");
    });
    const { result, rerender, scroll } = renderFiller(onFillGap);

    scroll();
    await waitFor(() => expect(result.current.status.failures.has("g1")).toBe(true));

    rerender({ conversationKey: "conversation-a", historyGaps: [] });
    expect(result.current.status.failures.size).toBe(0);
  });

  it("drops a fill still in flight when the conversation changes", async () => {
    const onFillGap = vi.fn(
      () =>
        new Promise<void>(() => {
          // Intentionally unresolved until after the conversation switch.
        }),
    );
    const { result, rerender, scroll } = renderFiller(onFillGap);

    scroll();
    await waitFor(() => expect(result.current.status.fillingGapId).toBe("g1"));

    rerender({ conversationKey: "conversation-b" });
    expect(result.current.status.fillingGapId).toBeNull();
  });

  it("does not prefetch a gap off screen before the view moves", async () => {
    const onFillGap = vi.fn(async () => {});
    const { scroll } = renderFiller(onFillGap, undefined, { engaged: false });
    await waitForAnimationFrame();
    await waitForAnimationFrame();
    expect(onFillGap).not.toHaveBeenCalled();

    scroll();
    await waitFor(() =>
      expect(onFillGap).toHaveBeenCalledWith("g1", "older", expect.any(Function)),
    );
  });

  it("fills a gap already on screen as the conversation opens, from below while following", async () => {
    const onFillGap = vi.fn(async () => {});
    // The rows added from below push the gap up and away, instead of keeping it
    // on screen page after page.
    renderFiller(onFillGap, { top: 300, hasAbove: true }, { engaged: false, following: true });

    await waitFor(() =>
      expect(onFillGap).toHaveBeenCalledWith("g1", "older", expect.any(Function)),
    );
  });
});
