import type { GitAction } from "./useGitAction";

/** Runs one of the header's Git actions; true when a dialog opened. */
type RunGitAction = (action: GitAction) => boolean;

const hosts = new Map<number, RunGitAction>();

/** Offers a conversation's Git dialogs to the controls outside its header. */
export function registerGitActionHost(featureId: number, run: RunGitAction): () => void {
  hosts.set(featureId, run);
  return () => {
    if (hosts.get(featureId) === run) hosts.delete(featureId);
  };
}

/**
 * Runs a Git action of this conversation, whichever others are on screen.
 * `false` when its header is not there to run it.
 */
export function runGitAction(featureId: number, action: GitAction): boolean {
  const run = hosts.get(featureId);
  if (!run) return false;
  run(action);
  return true;
}
