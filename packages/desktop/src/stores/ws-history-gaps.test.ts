import { describe, expect, it } from "vitest";
import type { AgentBlockData } from "@/types/agent-block";
import {
  markHistoryLoaded,
  markPageLoaded,
  maxLoadedMessageDbId,
  mergeSnapshotHistoryGaps,
  NO_HISTORY_GAPS,
  snapshotHistoryGaps,
  type HistoryGap,
} from "./ws-history-gaps";

function block(id: string, type: AgentBlockData["type"] = "text"): AgentBlockData {
  return { id, type, content: id };
}

function bounds(gaps: HistoryGap[]): Array<[number | null, number]> {
  return gaps.map(({ afterId, beforeId }) => [afterId, beforeId]);
}

describe("snapshotHistoryGaps", () => {
  it("has no gap when the snapshot holds the whole session", () => {
    expect(snapshotHistoryGaps({ blocks: [], hasMore: false, oldestMessageId: 5 })).toBe(
      NO_HISTORY_GAPS,
    );
  });

  it("makes every row shipped ahead of the latest page an island between two gaps", () => {
    const gaps = snapshotHistoryGaps({
      blocks: [block("msg-3", "user_message"), block("msg-40", "tool_call"), block("msg-90")],
      hasMore: true,
      oldestMessageId: 90,
    });
    // The first prompt and a tool call whose result is in the page: neither
    // follows the rows around it, so each sits between two gap rows.
    expect(bounds(gaps)).toEqual([
      [null, 3],
      [3, 40],
      [40, 90],
    ]);
  });
});

describe("markHistoryLoaded", () => {
  const gap: HistoryGap = { id: "a", afterId: 10, beforeId: 100 };

  it("shrinks a gap from below and keeps its id", () => {
    expect(markHistoryLoaded([gap], 60, 99)).toEqual([{ id: "a", afterId: 10, beforeId: 60 }]);
  });

  it("shrinks a gap from above and keeps its id", () => {
    expect(markHistoryLoaded([gap], 11, 40)).toEqual([{ id: "a", afterId: 40, beforeId: 100 }]);
  });

  it("splits a gap around an island, giving the newer part a new id", () => {
    const [older, newer] = markHistoryLoaded([gap], 30, 40);
    expect(older).toEqual({ id: "a", afterId: 10, beforeId: 30 });
    expect(newer.id).not.toBe("a");
    expect(bounds([newer])).toEqual([[40, 100]]);
  });

  it("closes a gap a range covers, and one left with no id between its bounds", () => {
    expect(markHistoryLoaded([gap], 5, 200)).toEqual([]);
    expect(markHistoryLoaded([gap], 11, 99)).toEqual([]);
  });

  it("closes every gap a page reaching the start of the session covers", () => {
    const gaps: HistoryGap[] = [
      { id: "a", afterId: null, beforeId: 3 },
      { id: "b", afterId: 3, beforeId: 90 },
    ];
    expect(markHistoryLoaded(gaps, -Infinity, 89)).toEqual([]);
  });

  it("hands back the same list when the range touches no gap", () => {
    const gaps = [gap];
    expect(markHistoryLoaded(gaps, 100, Infinity)).toBe(gaps);
    expect(markHistoryLoaded(gaps, -Infinity, 10)).toBe(gaps);
  });
});

describe("markPageLoaded", () => {
  it("makes a row the page ships from outside its range an island", () => {
    const gaps: HistoryGap[] = [{ id: "a", afterId: 10, beforeId: 100 }];
    const parent = block("msg-20", "tool_call");
    expect(bounds(markPageLoaded(gaps, [parent, block("msg-80")], 80, 99))).toEqual([
      [10, 20],
      [20, 80],
    ]);
  });
});

describe("mergeSnapshotHistoryGaps", () => {
  it("opens an internal gap when a newer snapshot starts after the loaded tail and keeps earlier gap ids", () => {
    const earlier: HistoryGap = { id: "g-old", afterId: null, beforeId: 100 };
    const merged = mergeSnapshotHistoryGaps([earlier], 300, {
      blocks: [block("msg-400", "tool_call"), block("msg-500"), block("msg-600")],
      hasMore: true,
      oldestMessageId: 500,
      maxMessageId: 600,
    });
    expect(merged[0]).toEqual(earlier);
    expect(bounds(merged)).toEqual([
      [null, 100],
      [300, 400],
      [400, 500],
    ]);
  });

  it("closes gaps covered by an overlapping or full snapshot without reintroducing filled history", () => {
    const existing: HistoryGap[] = [{ id: "g-old", afterId: 100, beforeId: 300 }];
    expect(
      mergeSnapshotHistoryGaps(existing, 300, {
        blocks: [block("msg-200"), block("msg-305")],
        hasMore: true,
        oldestMessageId: 200,
        maxMessageId: 305,
      }),
    ).toEqual([{ id: "g-old", afterId: 100, beforeId: 200 }]);

    expect(
      mergeSnapshotHistoryGaps(existing, 300, {
        blocks: [block("msg-100"), block("msg-305")],
        hasMore: false,
        oldestMessageId: 100,
        maxMessageId: 305,
      }),
    ).toBe(NO_HISTORY_GAPS);
  });

  it("does not close ranges above maxMessageId when a stale older snapshot arrives", () => {
    const existing: HistoryGap[] = [{ id: "g-old", afterId: null, beforeId: 300 }];
    const merged = mergeSnapshotHistoryGaps(existing, 300, {
      blocks: [block("msg-200"), block("msg-250")],
      hasMore: true,
      oldestMessageId: 200,
      maxMessageId: 250,
    });
    expect(merged[0].id).toBe("g-old");
    expect(bounds(merged)).toEqual([
      [null, 200],
      [250, 300],
    ]);
  });

  it("preserves gaps above maxMessageId when a stale older snapshot has hasMore: false", () => {
    const existing: HistoryGap[] = [
      { id: "g1", afterId: null, beforeId: 1 },
      { id: "g2", afterId: 1, beforeId: 200 },
    ];
    const merged = mergeSnapshotHistoryGaps(existing, 350, {
      blocks: [block("msg-1"), block("msg-150")],
      hasMore: false,
      oldestMessageId: 1,
      maxMessageId: 150,
    });
    expect(merged).toEqual([{ id: "g2", afterId: 150, beforeId: 200 }]);
  });

  it("infers stale upper bound from snapshot blocks when maxMessageId is omitted", () => {
    const existing: HistoryGap[] = [{ id: "g-old", afterId: null, beforeId: 300 }];
    const merged = mergeSnapshotHistoryGaps(existing, 300, {
      blocks: [block("msg-200"), block("msg-250")],
      hasMore: true,
      oldestMessageId: 200,
      maxMessageId: null,
    });
    expect(bounds(merged)).toEqual([
      [null, 200],
      [250, 300],
    ]);
  });

  it("does not create overlapping gaps when maxMessageId < oldestMessageId or existingTailId < gap.beforeId", () => {
    const existing: HistoryGap[] = [{ id: "g-old", afterId: null, beforeId: 300 }];
    expect(
      mergeSnapshotHistoryGaps(existing, 300, {
        blocks: [],
        hasMore: true,
        oldestMessageId: 200,
        maxMessageId: 0,
      }),
    ).toBe(existing);

    const trailingGap: HistoryGap[] = [
      { id: "g1", afterId: null, beforeId: 10 },
      { id: "g2", afterId: 10, beforeId: 300 },
    ];
    expect(
      bounds(
        mergeSnapshotHistoryGaps(trailingGap, 10, {
          blocks: [block("msg-500"), block("msg-600")],
          hasMore: true,
          oldestMessageId: 500,
          maxMessageId: 600,
        }),
      ),
    ).toEqual([
      [null, 10],
      [10, 300],
      [300, 500],
    ]);
  });

  it("treats non-positive existingTailId (0) as empty and walks nested childBlocks in maxLoadedMessageDbId", () => {
    expect(
      bounds(
        mergeSnapshotHistoryGaps([], 0, {
          blocks: [block("msg-500"), block("msg-600")],
          hasMore: true,
          oldestMessageId: 500,
          maxMessageId: 600,
        }),
      ),
    ).toEqual([[null, 500]]);

    const taskWithChildren: AgentBlockData = {
      ...block("msg-290", "tool_call"),
      childBlocks: [block("msg-380")],
    };
    expect(maxLoadedMessageDbId([block("synthetic-1")], 0)).toBeNull();
    expect(maxLoadedMessageDbId([taskWithChildren], 290)).toBe(380);
  });
});
