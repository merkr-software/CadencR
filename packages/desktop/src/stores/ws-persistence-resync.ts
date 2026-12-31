import { showPersistenceRepairFailure } from "./ws-session-presentation";
import { capturePersistenceRepair } from "./ws-persistence-repair-plan";
import type { StoreAccessors } from "./ws-envelope-types";
import { resyncRecoveredPersistence } from "./ws-session-resync";
import type { StreamingState } from "./ws-message-processing";
import { sameTranscript } from "./ws-session-types";

const repairs = new WeakMap<StreamingState, { retriggered: boolean }>();

export function repairRecoveredPersistence(ctx: StoreAccessors, sessionId: string): void {
  const owner = ctx.get().sessions[sessionId];
  if (!owner) return;
  const existing = repairs.get(owner.streamingState);
  if (existing) {
    existing.retriggered = true;
    return;
  }
  const repair = { retriggered: false };
  repairs.set(owner.streamingState, repair);
  void resyncRecoveredPersistence(ctx, sessionId)
    .catch(() => {
      if (!sameTranscript(ctx.get().sessions[sessionId], owner)) return;
      showPersistenceRepairFailure(sessionId);
    })
    .finally(() => {
      repairs.delete(owner.streamingState);
      const session = ctx.get().sessions[sessionId];
      if (
        repair.retriggered &&
        sameTranscript(session, owner) &&
        capturePersistenceRepair(session)
      ) {
        repairRecoveredPersistence(ctx, sessionId);
      }
    });
}
