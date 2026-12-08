/**
 * Why the renderer is asked to confirm a close. Quitting stops the service and
 * every agent with it; closing the last window on macOS does not: the app,
 * and its agents, keep running in the Dock.
 */
export interface AppCloseRequest {
  id: number;
  quitting: boolean;
}

/** What a quit does with the agent turns still in progress. */
export interface AppCloseAnswer {
  /**
   * Resume them on the next launch (the default), or leave them stopped.
   * Background work alone stays stopped either way.
   */
  resumeAgents: boolean;
}

/** A quit nobody answered (no window, no agent working) resumes its turns. */
export const RESUME_ON_NEXT_LAUNCH: AppCloseAnswer = { resumeAgents: true };
