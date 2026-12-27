import type { GitSuccessResponse } from "@/api/generated";
import { DESTROY_SCRIPT_FAILED, DIRTY_WORKTREE } from "@/lib/archive-cleanup-report";

/** What the user agreed to lose: changes, and the cleanup of failed destroy commands. */
export interface RemovalConsent {
  force: boolean;
  skip_destroy_commands: boolean;
}

export const NO_CONSENT: RemovalConsent = { force: false, skip_destroy_commands: false };

/** Why the service kept a worktree the user asked to remove; both can be forced. */
export interface RemovalBlock {
  path: string;
  reason: typeof DIRTY_WORKTREE | typeof DESTROY_SCRIPT_FAILED;
  error: string | null;
  /** What the blocked attempt already had. */
  consent: RemovalConsent;
}

export function removalBlock(
  path: string,
  result: GitSuccessResponse,
  consent: RemovalConsent,
): RemovalBlock | null {
  const reason = result.blocked_reason;
  if (reason !== DIRTY_WORKTREE && reason !== DESTROY_SCRIPT_FAILED) return null;
  return { path, reason, error: result.error ?? null, consent };
}

/** The attempt after `block`, past only the refusal the user just confirmed. */
export function consentPast(block: RemovalBlock): RemovalConsent {
  return block.reason === DESTROY_SCRIPT_FAILED
    ? { ...block.consent, skip_destroy_commands: true }
    : { ...block.consent, force: true };
}
