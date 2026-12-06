/**
 * Per-feature output of the Git actions that run in the background without
 * their own PTY: merge and update. Same lifecycle as the commit and push
 * stores (`git/<op>.start` → `.output` → `.complete`), one slice each so a
 * merge and an update never share a buffer.
 */
import { createGitOutputStore, type GitOutputStoreBundle } from "./createGitOutputStore";

export const mergeOutput: GitOutputStoreBundle = createGitOutputStore();
export const updateOutput: GitOutputStoreBundle = createGitOutputStore();
