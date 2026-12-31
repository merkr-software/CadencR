import { describe, expect, it } from "vitest";
import type { ConversationObject, WidgetAnswer } from "@/api/generated";
import { buildUiSubmissionText } from "@/lib/generative-ui/ui-submission";
import { widgetHash } from "@/lib/generative-ui/ui-state-store";
import { answerLines, homeObjects, homeObjectTitle } from "./home-objects";

const AT = "2026-12-31T09:00:00Z";

function spec(elements: Record<string, unknown>, root = "root"): string {
  return JSON.stringify({ root, elements });
}

const FORM = spec({
  root: { type: "Card", props: { title: "Database" }, children: ["send"] },
  send: { type: "Button", props: { label: "Send", action: "submit" }, children: [] },
});
const STATS = spec({
  root: { type: "Stack", props: {}, children: ["title"] },
  title: { type: "Heading", props: { text: "Coverage" }, children: [] },
});

const widget = (message_id: number, source: string): ConversationObject => ({
  kind: "widget",
  message_id,
  source,
  created_at: AT,
});

function answer(source: string, state: Record<string, unknown>): WidgetAnswer {
  const content = buildUiSubmissionText({ widget: widgetHash(source), button: null, state });
  if (content === null) throw new Error("the answer is too large");
  return { content, created_at: AT };
}

describe("homeObjects", () => {
  it("lists the latest first, a form with the answer it got", () => {
    const listed = homeObjects({
      objects: [widget(1, FORM), widget(2, STATS)],
      answers: [answer(FORM, { engine: "sqlite" })],
    });
    expect(listed.map(({ messageId, status }) => [messageId, status])).toEqual([
      [2, null],
      [1, "submitted"],
    ]);
    expect(listed[1]?.answer?.state).toEqual({ engine: "sqlite" });
  });

  it("says a form still waits, and that a chart waits for nothing", () => {
    const listed = homeObjects({ objects: [widget(1, FORM), widget(2, STATS)], answers: [] });
    expect(listed.map(({ status }) => status)).toEqual([null, "unanswered"]);
  });

  it("gives each object its own key, two copies of a form included", () => {
    const listed = homeObjects({ objects: [widget(1, FORM), widget(1, FORM)], answers: [] });
    expect(new Set(listed.map(({ key }) => key)).size).toBe(2);
  });
});

describe("homeObjectTitle", () => {
  it("reads the name a widget gives itself, its root first", () => {
    expect(homeObjectTitle(widget(1, FORM))).toBe("Database");
    expect(homeObjectTitle(widget(1, STATS))).toBe("Coverage");
    expect(homeObjectTitle(widget(1, "not json"))).toBeNull();
  });

  it("reads a drawing's title or first heading without running it", () => {
    const drawing = (source: string): ConversationObject => ({
      kind: "drawing",
      message_id: 1,
      source,
      created_at: AT,
    });
    expect(homeObjectTitle(drawing("<h2>Two\n  machines</h2>"))).toBe("Two machines");
    expect(homeObjectTitle(drawing("<script>window.ran = true</script><p>x</p>"))).toBeNull();
    expect("ran" in window).toBe(false);
  });
});

describe("answerLines", () => {
  it("keeps what a line can say", () => {
    const state = { engine: "sqlite", tags: ["a", "b"], notes: "", nested: { a: 1 }, on: false };
    expect(answerLines({ widget: "w", button: null, state })).toEqual([
      { name: "engine", value: "sqlite" },
      { name: "tags", value: "a, b" },
      { name: "on", value: "false" },
    ]);
  });
});
