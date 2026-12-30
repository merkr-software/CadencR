import { describe, expect, it } from "vitest";
import type { NotchAgent, NotchNotification, NotchSnapshot } from "@/shared/notch";
import {
  answeredFeatureIds,
  isAnsweredPeek,
  withoutAnsweredPeeks,
  withoutOvertakenPeeks,
} from "./notch-answered";
import { notchAgent } from "./notch-fixtures";

function snapshot(...agents: [number, NotchAgent["status"]][]): NotchSnapshot {
  return { agents: agents.map(([featureId, status]) => notchAgent(featureId, status)) };
}

function peek(
  id: string,
  featureId: number | null,
  status: NotchNotification["status"] = "needs_input",
): NotchNotification {
  return { id, featureId, projectId: featureId, status, title: null, body: "" };
}

describe("answeredFeatureIds", () => {
  it("lists agents that stopped waiting, whether they resumed or finished", () => {
    const before = snapshot([1, "question"], [2, "question"], [3, "question"], [4, "running"]);
    const after = snapshot([1, "running"], [2, "done"], [3, "question"], [4, "question"]);

    expect([...answeredFeatureIds(before, after)]).toEqual([1, 2]);
  });

  it("ignores agents that never waited", () => {
    const before = snapshot([1, "running"], [2, "done"]);

    expect(answeredFeatureIds(before, snapshot([1, "done"], [2, "running"])).size).toBe(0);
  });

  it("takes a missing agent for a gap, not an answer", () => {
    const before = snapshot([1, "question"], [2, "question"]);

    expect(answeredFeatureIds(before, snapshot()).size).toBe(0);
    expect([...answeredFeatureIds(before, snapshot([2, "running"]))]).toEqual([2]);
  });
});

describe("isAnsweredPeek", () => {
  it("is a permission or question peek about an answered feature", () => {
    expect(isAnsweredPeek(peek("ask-1", 1), new Set([1]))).toBe(true);
    expect(isAnsweredPeek(peek("ask-2", 2), new Set([1]))).toBe(false);
  });

  it("never applies to finished, failed or preview peeks", () => {
    const answered = new Set([1]);
    expect(isAnsweredPeek(peek("done-1", 1, "completed"), answered)).toBe(false);
    expect(isAnsweredPeek(peek("failed-1", 1, "error"), answered)).toBe(false);
    expect(isAnsweredPeek(peek("preview", null), answered)).toBe(false);
  });
});

describe("withoutAnsweredPeeks", () => {
  it("drops only the answered agents' permission and question peeks", () => {
    const queue = [
      peek("ask-1", 1),
      peek("done-1", 1, "completed"),
      peek("ask-2", 2),
      peek("preview", null),
    ];

    expect(withoutAnsweredPeeks(queue, new Set([1])).map((n) => n.id)).toEqual([
      "done-1",
      "ask-2",
      "preview",
    ]);
  });

  it("keeps the same queue when no peek was answered", () => {
    const queue = [peek("ask-2", 2), peek("failed-1", 1, "error")];

    expect(withoutAnsweredPeeks(queue, new Set([1]))).toBe(queue);
    expect(withoutAnsweredPeeks(queue, new Set())).toBe(queue);
  });
});

describe("withoutOvertakenPeeks", () => {
  it("drops what an agent finished before it went back to work, and nothing else", () => {
    const queue = [
      peek("done-1", 1, "completed"),
      peek("failed-2", 2, "error"),
      peek("ask-3", 3),
      peek("done-4", 4, "completed"),
      peek("done-gone", 5, "completed"),
      peek("preview", null, "completed"),
    ];
    const now = snapshot([1, "running"], [2, "running"], [3, "running"], [4, "done"]);

    expect(withoutOvertakenPeeks(queue, now).map((n) => n.id)).toEqual([
      "ask-3",
      "done-4",
      "done-gone",
      "preview",
    ]);
  });
});
