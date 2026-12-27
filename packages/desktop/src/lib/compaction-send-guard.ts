import { translateUi } from "@/lib/i18n/ui";
import type { PromptSource } from "@/api/generated";
import type { PromptAttachmentPayload } from "@/types/agent-types";

/**
 * Why a prompt cannot go out while the session compacts, or null when it can:
 * only a typed prompt without attachments waits out a compaction (the service
 * refuses the rest). Shared by this machine's composer and a remote one.
 */
export function compactionSendRefusal(
  isCompacting: boolean,
  prompt: { attachments?: readonly PromptAttachmentPayload[]; source?: PromptSource },
): Error | null {
  if (!isCompacting) return null;
  if (prompt.attachments?.length) {
    return new Error(
      translateUi(
        "conversation.webSocketSessionAgentTab.keepAttachmentsInTheComposerUntilCompactionFinishes",
        "Keep attachments in the composer until compaction finishes.",
      ),
    );
  }
  if (prompt.source) {
    return new Error(
      translateUi(
        "conversation.webSocketSessionAgentTab.submitAgainAfterCompaction",
        "Compaction is in progress. Submit again once it finishes.",
      ),
    );
  }
  return null;
}
