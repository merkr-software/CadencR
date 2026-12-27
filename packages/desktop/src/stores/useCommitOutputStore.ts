/**
 * Per-feature streaming buffer for the commit dialog's terminal pane.
 *
 * The backend's `git/commit.start` resets the buffer; each
 * `git/commit.output` envelope appends one *chunk* (raw PTY read — may
 * be a partial line, multiple lines, or carriage-return progress
 * sequences); `git/commit.complete` marks the run as finished.
 *
 * Each feature has one atomic entry containing its output and lifecycle
 * status, so impossible running/failed combinations cannot be represented.
 * The implementation is shared with `usePushOutputStore`.
 */
import { createGitOutputStore } from "./createGitOutputStore";

const bundle = createGitOutputStore();

/** The whole bundle, for consumers shared with the other Git runs. */
export const commitOutput = bundle;

export const useCommitOutputStore = bundle.useStore;

/** Narrow selector: current lifecycle status for one feature. */
export const selectCommitStatus = bundle.selectStatus;
