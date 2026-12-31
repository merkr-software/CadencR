import type { AskStatus, ConversationObject, ConversationObjects } from "@/api/generated";
import { isRecord } from "@/lib/generative-ui/json-safety";
import { parseUiSpec } from "@/lib/generative-ui/spec-parse";
import { widgetHash } from "@/lib/generative-ui/ui-state-store";
import { parseUiSubmissionText, type UiSubmission } from "@/lib/generative-ui/ui-submission";

/** Where an interactive UI stands; a visual has nothing to answer. */
export type HomeObjectStatus = AskStatus | "unanswered";

export interface HomeObject {
  key: string;
  object: ConversationObject;
  /** The message it was drawn in; null once that message is gone. */
  messageId: number | null;
  status: HomeObjectStatus | null;
  /** What the user answered in it. */
  answer: UiSubmission | null;
}

/** A widget only waits for an answer when it has a button that sends one. */
const SUBMITS = /"action"\s*:\s*"submit"/;

/**
 * What the agent drew in the conversation, the latest first, each interactive
 * UI with its answer: a widget and its answer name each other by the hash of
 * the widget's source, as in the transcript.
 */
export function homeObjects({ objects, answers }: ConversationObjects): HomeObject[] {
  const byWidget = new Map<string, UiSubmission>();
  for (const { content } of answers) {
    const answer = parseUiSubmissionText(content);
    if (answer) byWidget.set(answer.widget, answer);
  }
  return objects.map((object, index) => homeObject(object, index, byWidget)).toReversed();
}

function homeObject(
  object: ConversationObject,
  index: number,
  answers: ReadonlyMap<string, UiSubmission>,
): HomeObject {
  const base = { object, messageId: object.message_id ?? null, status: null, answer: null };
  switch (object.kind) {
    case "visual":
      return { ...base, key: `visual:${object.visual_id}` };
    case "ask":
      return { ...base, key: `ask:${object.created_at}:${index}`, status: object.status };
    case "drawing":
      return { ...base, key: `drawing:${object.message_id}:${index}` };
    case "widget": {
      const answer = answers.get(widgetHash(object.source)) ?? null;
      const waits = SUBMITS.test(object.source);
      return {
        ...base,
        key: `widget:${object.message_id}:${index}`,
        status: answer ? "submitted" : waits ? "unanswered" : null,
        answer,
      };
    }
  }
}

/** The name an object gives itself, if it has one. */
export function homeObjectTitle(object: ConversationObject): string | null {
  switch (object.kind) {
    case "visual":
    case "ask":
      return object.title?.trim() || null;
    case "drawing":
      return drawingTitle(object.source);
    case "widget":
      return widgetTitle(object.source);
  }
}

/** The start of a page names it; the rest can be megabytes of data. */
const TITLE_SOURCE_CHARS = 20_000;

function drawingTitle(source: string): string | null {
  // Parsed, never run: a document made this way executes no script and loads nothing.
  const page = new DOMParser().parseFromString(source.slice(0, TITLE_SOURCE_CHARS), "text/html");
  const named = page.querySelector("title, h1, h2, h3, h4");
  return named?.textContent?.replace(/\s+/g, " ").trim() || null;
}

function widgetTitle(source: string): string | null {
  const parsed = parseUiSpec(source, false);
  if (parsed.status !== "ok") return null;
  const { elements, root } = parsed.spec;
  // The root first, then the order they were written in.
  for (const element of [elements[root], ...Object.values(elements)]) {
    if (!element || !isRecord(element.props)) continue;
    const name =
      element.type === "Heading"
        ? element.props.text
        : element.type === "Card"
          ? element.props.title
          : null;
    if (typeof name === "string" && name.trim()) return name.trim();
  }
  return null;
}

/** An answer's values, as "name: value" lines; what is empty or nested is left to the conversation. */
export function answerLines({ state }: UiSubmission): { name: string; value: string }[] {
  return Object.entries(state).flatMap(([name, value]) => {
    const text = Array.isArray(value)
      ? value.filter((entry) => typeof entry !== "object").join(", ")
      : typeof value === "object"
        ? ""
        : String(value ?? "");
    return text.trim() ? [{ name, value: text.trim() }] : [];
  });
}
