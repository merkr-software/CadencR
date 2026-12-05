import { useLayoutEffect, useMemo } from "react";
import type { AgentBlockData } from "@/types/agent-block";
import { useLatestRef } from "@/hooks/useLatestRef";
import { syncScopeSubmissions } from "@/lib/generative-ui/ui-state-store";
import { collectUiSubmissions, uiSubmissionSignature } from "@/lib/generative-ui/ui-submission";

/**
 * Mirrors a conversation's widget answers (Cadencr-generated prompts its
 * transcript hides) into the widget store, so each widget locks on what it
 * sent, on every device and after a reload. It runs again only when an
 * answer arrives, leaves (a rewind) or changes delivery state, not on each
 * stream delta; before paint, so a reopened widget never shows unlocked.
 */
export function useUiSubmissionSync(scope: string | null, blocks: readonly AgentBlockData[]): void {
  const signature = useMemo(() => uiSubmissionSignature(blocks), [blocks]);
  const latestBlocks = useLatestRef(blocks);
  useLayoutEffect(() => {
    if (scope === null) return;
    syncScopeSubmissions(scope, collectUiSubmissions(latestBlocks.current));
  }, [latestBlocks, scope, signature]);
}
