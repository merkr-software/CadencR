import { updateSession } from "./ws-session-types";
import type { SessionEntry, WsSessionStore } from "./ws-session-types";
import { getGetFeatureSettingsQueryKey } from "@/api/generated";
import { queryClient } from "@/lib/queryClient";
import { invalidateWorktreeQueries } from "@/lib/worktreeQueries";

interface WorktreeStoreAccessors {
  get: () => WsSessionStore;
  set: (partial: Partial<WsSessionStore>) => void;
  getSession: (sessionId: string) => SessionEntry;
}

export function handleWorktreeEvent(
  ctx: WorktreeStoreAccessors,
  sessionId: string,
  action: string,
  payload: unknown,
): void {
  const value = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const payloadString = (key: string): string | null =>
    typeof value[key] === "string" ? (value[key] as string) : null;

  switch (action) {
    case "worktree.creating":
      ctx.set(
        updateSession(ctx.get(), sessionId, {
          worktreeStatus: "creating",
          worktreeBranch: payloadString("branch"),
          worktreePath: payloadString("path"),
          worktreeError: null,
        }),
      );
      break;
    case "worktree.created": {
      invalidateWorktreeQueries();
      // The worktree was just recorded in the feature's settings, which the
      // header reads its branch from.
      const featureId = value.feature_id;
      if (typeof featureId === "number") {
        void queryClient.invalidateQueries({ queryKey: getGetFeatureSettingsQueryKey(featureId) });
      }
      ctx.set(
        updateSession(ctx.get(), sessionId, {
          worktreeStatus: "created",
          worktreeBranch: payloadString("branch"),
          worktreePath: payloadString("path"),
        }),
      );
      break;
    }
    case "worktree.setup_running":
      ctx.set(
        updateSession(ctx.get(), sessionId, {
          worktreeStatus: "setup_running",
          worktreeError: null,
          worktreeSetupOutput: [],
        }),
      );
      break;
    case "worktree.setup_output": {
      const session = ctx.getSession(sessionId);
      const line = payloadString("line");
      if (!line) break;
      const output = value.replace === true ? [line] : [...session.worktreeSetupOutput, line];
      ctx.set(
        updateSession(ctx.get(), sessionId, {
          worktreeSetupOutput: output,
        }),
      );
      break;
    }
    case "worktree.ready":
      ctx.set(
        updateSession(ctx.get(), sessionId, { worktreeStatus: "ready", worktreeError: null }),
      );
      break;
    case "worktree.setup_error": {
      const output = payloadString("output");
      ctx.set(
        updateSession(ctx.get(), sessionId, {
          worktreeStatus: "setup_error",
          worktreeError: payloadString("error") ?? payloadString("message"),
          ...(output != null ? { worktreeSetupOutput: output ? [output] : [] } : {}),
        }),
      );
      break;
    }
  }
}
