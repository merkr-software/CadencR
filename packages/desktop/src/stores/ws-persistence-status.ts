import { translateUi } from "@/lib/i18n/ui";
import { sessionToastScope } from "@/lib/ws-session-id";
import { z } from "zod";
import { PersistenceStatusState, type SessionPersistenceStatusPayload } from "@/api/generated";
import { toast } from "@/lib/toast";
import type { StoreAccessors } from "./ws-envelope-types";
import { updateSession } from "./ws-session-types";
import { repairRecoveredPersistence } from "./ws-persistence-resync";

const persistenceStatusSchema = z.object({
  status: z.enum(PersistenceStatusState),
  message: z.string().trim().min(1),
}) satisfies z.ZodType<SessionPersistenceStatusPayload>;

export type PersistenceStatus = SessionPersistenceStatusPayload;

/** Saving the transcript can fail while the agent continues working. */
export function handlePersistenceStatus(
  ctx: StoreAccessors,
  sessionId: string,
  payload: unknown,
): void {
  const parsed = persistenceStatusSchema.safeParse(payload);
  if (!parsed.success) {
    toast.error(
      translateUi(
        "conversation.history.invalidSave",
        "The service sent an invalid transcript saving update.",
      ),
      { scope: sessionToastScope(sessionId) },
    );
    return;
  }
  const previous = ctx.getSession(sessionId).persistenceStatus;
  const next = parsed.data;
  if (previous?.status === next.status && previous.message === next.message) {
    if (next.status === "recovered") repairRecoveredPersistence(ctx, sessionId);
    return;
  }
  ctx.set(updateSession(ctx.get(), sessionId, { persistenceStatus: next }));
  // Initial/replayed healthy state is quiet; announce a confirmed repair only
  // when this viewer actually saw the warning it resolves.
  if (next.status === "recovered" && previous && previous.status !== "recovered") {
    toast.success(next.message, {
      scope: sessionToastScope(sessionId),
      id: `transcript-persistence:${sessionId}`,
    });
  }
  if (next.status === "recovered") repairRecoveredPersistence(ctx, sessionId);
}
