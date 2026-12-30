import { z } from "zod";
import type { SessionPromptSuggestionPayload } from "@/api/generated";
import type { StoreAccessors } from "./ws-envelope-types";
import { canHoldPromptSuggestion } from "./ws-prompt-suggestion";
import { updateSession } from "./ws-session-update";

const promptSuggestionSchema: z.ZodType<SessionPromptSuggestionPayload> = z.object({
  session_id: z.string(),
  text: z.string().trim().min(1),
});

/** `session.prompt_suggestion`: what the agent suggests the user sends next. */
export function handlePromptSuggestion(
  ctx: StoreAccessors,
  sessionId: string,
  payload: unknown,
): void {
  const parsed = promptSuggestionSchema.safeParse(payload);
  if (!parsed.success) {
    // Nobody waits for a suggestion: there is nothing to tell the user.
    console.warn("[ws-session] dropped malformed prompt_suggestion envelope", parsed.error);
    return;
  }
  const session = ctx.getSession(sessionId);
  if (session.sessionDbId == null || String(session.sessionDbId) !== parsed.data.session_id) return;
  if (!canHoldPromptSuggestion(session)) return;
  ctx.set(updateSession(ctx.get(), sessionId, { promptSuggestion: parsed.data.text }));
}
