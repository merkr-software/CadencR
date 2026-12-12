import { useCallback, useMemo } from "react";
import {
  appendComposerContext,
  useComposerContextItems,
  useComposerContextStore,
} from "@/stores/composer-context-store";
import { endLaunchPlan } from "@/lib/mesh/launch-plan";
import type { SendFn } from "../agent-prompt-send";
import { settleSentReviewComments } from "./review-comments";
import { useSideQuestionRoute } from "./useSideQuestionRoute";

/**
 * Wraps a send function so the composer's context tray rides along: its items
 * are appended to the prompt text, and removed only once the send succeeded
 * (a failed send keeps them, like it keeps the draft). Only the items sent are
 * removed: one added while the send was in flight waits for the next message.
 *
 * A `/cadencr:side` prompt is routed to a side conversation first, and keeps
 * the tray for the agent's own next prompt. `decorate` rewrites the typed text
 * first (the skill wizard's flags after the command, for the machine the
 * conversation's launch plan runs it on); the draft, history and a failed
 * send's restore all keep the text as typed.
 */
export function useContextualSend(
  key: string,
  conversation: {
    featureId?: number;
    sessionId?: number;
    /** Its ws session: a launch plan the wizard asked for ends with the send. */
    wsSessionId?: string;
  },
  decorate: (text: string) => string | Promise<string>,
) {
  const { featureId, sessionId, wsSessionId } = conversation;
  const items = useComposerContextItems(key);
  const routeSideQuestion = useSideQuestionRoute(sessionId, featureId);
  const withContext = useCallback(
    (send: SendFn): SendFn =>
      routeSideQuestion(async (text, attachments) => {
        const snapshot = useComposerContextStore.getState().items[key] ?? [];
        // Only a skill wizard that places its session waits; every other prompt leaves at once.
        try {
          const decorated = decorate(text);
          const outgoing = typeof decorated === "string" ? decorated : await decorated;
          await send(appendComposerContext(outgoing, snapshot), attachments);
        } finally {
          // The launch plan the wizard asked for lives for this send only.
          if (wsSessionId) endLaunchPlan(wsSessionId);
        }
        useComposerContextStore.getState().remove(key, ...snapshot.map((item) => item.id));
        void settleSentReviewComments(featureId, snapshot);
      }),
    [decorate, featureId, key, routeSideQuestion, wsSessionId],
  );
  const contextItemCount = items.length;
  return useMemo(() => ({ contextItemCount, withContext }), [contextItemCount, withContext]);
}
