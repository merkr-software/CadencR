/**
 * Why the renderer is asked to confirm a close. Quitting stops the service and
 * every agent with it; closing the last window on macOS does not: the app,
 * and its agents, keep running in the Dock.
 */
export interface AppCloseRequest {
  id: number;
  quitting: boolean;
}

/** What a quit does with the agents still working. */
export interface AppCloseAnswer {
  /**
   * Resume them on the next launch (the default), or leave them stopped:
   * turns in progress and agents waiting on background work alike.
   */
  resumeAgents: boolean;
}

/** A quit nobody answered (no window, no agent working) resumes its agents. */
export const RESUME_ON_NEXT_LAUNCH: AppCloseAnswer = { resumeAgents: true };
