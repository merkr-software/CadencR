import type { StateModel } from "@json-render/core";
import type { AgentBlockData } from "@/types/agent-block";
import { isUiSubmissionMessage } from "@/lib/agent-message-origin";
import { cloneRecord, isRecord } from "@/lib/generative-ui/json-safety";
import type { WidgetSubmission } from "@/lib/generative-ui/ui-state-store";
import {
  decodeXmlAttribute,
  encodeXmlAttribute,
  parseSessionEnvelope,
} from "@/lib/session-envelope";

/**
 * A widget's answer, as the agent reads it: the conversation sends it as a
 * Cadencr-generated prompt (`prompt.send` `source: "ui_submission"`), so the
 * transcript hides it and the widget that sent it locks on its values. A
 * `project_ask_ui` gate returns the same fields as its tool result instead.
 *
 *     <cadencr-ui-submit widget="1x2y3z" button="approve">
 *     {"engine":"sqlite","notes":""}
 *     </cadencr-ui-submit>
 */
export interface UiSubmission {
  /** `widgetHash()` of the widget that sent it. */
  widget: string;
  /** The submit button pressed, when the widget names several. */
  button: string | null;
  state: StateModel;
}

const TAG = "cadencr-ui-submit";
const MAX_STATE_JSON = 20_000;

/** The state as the agent receives it, or `null` when it is too large to send. */
function submissionStateJson(state: StateModel): string | null {
  // `<` is escaped so no value can close the envelope; JSON reads it back.
  const json = JSON.stringify(state).replaceAll("<", "\\u003c");
  return json.length > MAX_STATE_JSON ? null : json;
}

/** The prompt text of `submission`, or `null` when its state is too large. */
export function buildUiSubmissionText(submission: UiSubmission): string | null {
  const json = submissionStateJson(submission.state);
  if (json === null) return null;
  const button =
    submission.button === null ? "" : ` button="${encodeXmlAttribute(submission.button)}"`;
  return `<${TAG} widget="${encodeXmlAttribute(submission.widget)}"${button}>\n${json}\n</${TAG}>`;
}

function parseState(body: string): StateModel | null {
  try {
    const parsed: unknown = JSON.parse(body);
    return isRecord(parsed) ? cloneRecord(parsed) : null;
  } catch {
    // Not a body this module wrote: the message is no widget's answer.
    return null;
  }
}

export function parseUiSubmissionText(content: string): UiSubmission | null {
  const envelope = parseSessionEnvelope(content, TAG);
  if (!envelope) return null;
  const widget = decodeXmlAttribute(envelope.attributes.widget);
  const state = parseState(envelope.body);
  if (!widget || state === null) return null;
  return { widget, button: decodeXmlAttribute(envelope.attributes.button) ?? null, state };
}

function deliveryOf(block: AgentBlockData): WidgetSubmission["delivery"] {
  switch (block.promptDeliveryState) {
    case "pending_agent":
      return "sending";
    case "delivery_failed":
      return "failed";
    case "delivery_unknown":
      return "unknown";
    default:
      return "sent";
  }
}

/** What changes a widget's answer: a new message, or its delivery state. */
export function uiSubmissionSignature(blocks: readonly AgentBlockData[]): string {
  let signature = "";
  for (const block of blocks) {
    if (!isUiSubmissionMessage(block)) continue;
    signature += `${block.messageUuid ?? block.id}:${block.promptDeliveryState ?? ""}|`;
  }
  return signature;
}

/**
 * Each widget's latest answer in a transcript, by `widgetHash()`, numbered
 * by how many of its answers came before it. The transcript loads from its
 * tail and a widget comes before its answers, so once the widget is loaded
 * its answers are too; one still beyond a history gap only numbers the next
 * answer like an answer already stored, which the service then shows
 * instead of sending it twice.
 */
export function collectUiSubmissions(
  blocks: readonly AgentBlockData[],
): Map<string, WidgetSubmission> {
  const submissions = new Map<string, WidgetSubmission>();
  for (const block of blocks) {
    if (!isUiSubmissionMessage(block)) continue;
    const parsed = parseUiSubmissionText(block.content);
    if (!parsed) continue;
    const previous = submissions.get(parsed.widget);
    submissions.set(parsed.widget, {
      messageUuid: block.messageUuid ?? block.id,
      button: parsed.button,
      state: parsed.state,
      sentAt: block.createdAt ?? null,
      delivery: deliveryOf(block),
      attempt: previous === undefined ? 0 : previous.attempt + 1,
    });
  }
  return submissions;
}

function formatUuid(bytes: Uint8Array): string {
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * The message identity of a widget's `attempt`-th answer (0 first): the
 * same on every device, so two devices answering one widget at once send a
 * single message. The service keeps the first and refuses a second with
 * other values, then both devices lock on the first. An answer that failed
 * or got no receipt is in the transcript, so the next one takes the next
 * attempt; one whose echo never came reuses its identity, and its retry
 * cannot reach the agent twice. A name-based UUID (version 8, SHA-256).
 */
export async function uiSubmissionMessageUuid(widget: string, attempt: number): Promise<string> {
  const name = new TextEncoder().encode(`${TAG}\n${widget}\n${attempt}`);
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", name)).slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return formatUuid(bytes);
}
