import { isAxiosError } from "axios";
import type { FeaturePendingGateResponse, MessagePreviewResponse } from "@/api/generated";
import { effectiveGateKind, planText, sidebarGatePrompt } from "@/components/sidebar-pending-gate";
import { apiErrorMessage, isNotFound } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import { plainPreview } from "@/lib/notch/notch-action";
import { asRecord } from "@/stores/ws-envelope-payload-primitives";

/** A gate's line stays one short line: the OS clips the rest anyway. */
const MAX_GATE_TEXT = 140;

/** What a notification is about: a gate opening, or a turn ending. */
type BodyStatus = "completed" | "error" | "needs_input";

/** Where a conversation's notification text is read: its machine's service. */
interface NotificationBodySource {
  /** The open gate; null (or a 404) when none is open. */
  gate: () => Promise<FeaturePendingGateResponse | null>;
  /** The gate the notification is about, when known: another open gate is not described. */
  requestId?: string | null;
  preview: () => Promise<MessagePreviewResponse>;
}

/** Whitespace folded to single spaces, cut to `max` characters (not UTF-16 units) with an ellipsis. */
function oneLine(text: string, max = MAX_GATE_TEXT): string {
  const chars = Array.from(text.replace(/\s+/g, " ").trim());
  return chars.length > max
    ? `${chars
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`
    : chars.join("");
}

/** The plan's first line with words (its title, usually), without markdown. */
function planTitle(gate: FeaturePendingGateResponse): string | null {
  const payload = asRecord(gate.payload);
  const text = planText(asRecord(payload?.tool_input) ?? {}, payload?.preview);
  for (const line of text?.split("\n") ?? []) {
    const title = plainPreview(line.replace(/^\s*(>|\+|\d+[.)])\s+/, ""));
    if (title) return title;
  }
  return null;
}

/**
 * What an open gate asks, for a notification: the tool and its target, the
 * first question, or the plan's title. Null when the payload names nothing.
 */
export function gateNotificationText(gate: FeaturePendingGateResponse): string | null {
  const title = effectiveGateKind(gate) === "plan" ? planTitle(gate) : null;
  const text = title
    ? translateUi("notifications.gate.planWithTitle", "Plan ready for review: {{title}}", {
        title,
      })
    : sidebarGatePrompt(gate);
  return text ? oneLine(text) : null;
}

/**
 * Start of the agent's latest reply, for the notification's second line.
 * Best-effort: on failure we fall back to the feature title, so a cosmetic
 * fetch error never blocks the (still user-visible) notification.
 */
async function readMessagePreview(
  read: () => Promise<MessagePreviewResponse>,
): Promise<string | null> {
  try {
    const { preview } = await read();
    return preview && preview.length > 0 ? preview : null;
  } catch (e) {
    // The message only: a request error carries its config, and another machine's its token.
    console.warn("[notify] message preview fetch failed:", apiErrorMessage(e, String(e)));
    return null;
  }
}

/** The open gate; null when none is open, "unreachable" when the service did not answer (reported). */
async function readGate(
  read: () => Promise<FeaturePendingGateResponse | null>,
): Promise<FeaturePendingGateResponse | null | "unreachable"> {
  try {
    return await read();
  } catch (e) {
    // No gate open any more (answered, or raised again after a restart): not a failure.
    if (isNotFound(e)) return null;
    console.warn("[notify] pending gate fetch failed:", apiErrorMessage(e, String(e)));
    // No answer at all (offline, timed out): the preview, from the same service, would wait as long.
    return isAxiosError(e) && !e.response ? "unreachable" : null;
  }
}

/**
 * A notification's second line: what an open gate asks, else (a finished
 * turn, or a gate that can't be read) the start of the latest reply. Null
 * when neither can be read: the caller shows the conversation's title.
 */
export async function readNotificationBody(
  status: BodyStatus,
  source: NotificationBodySource,
): Promise<string | null> {
  if (status === "needs_input") {
    const gate = await readGate(source.gate);
    if (gate === "unreachable") return null;
    const sameGate = gate && (!source.requestId || gate.request_id === source.requestId);
    const text = sameGate ? gateNotificationText(gate) : null;
    if (text) return text;
  }
  return readMessagePreview(source.preview);
}
