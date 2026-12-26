import { updateSession } from "./ws-session-types";
import type { SessionEntry, WsSessionStore } from "./ws-session-types";
import { getGetFeatureSettingsQueryKey } from "@/api/generated";
import { queryClient } from "@/lib/queryClient";
import { invalidateWorktreeQueries } from "@/lib/worktreeQueries";
import { parseSetupRun, setupCommandReached, type WorktreeSetupRun } from "@/lib/launch/setup-run";
import type { WorktreeStatus } from "@/types/workflow";

interface WorktreeStoreAccessors {
  get: () => WsSessionStore;
  set: (partial: Partial<WsSessionStore>) => void;
  getSession: (sessionId: string) => SessionEntry;
}

type Payload = Record<string, unknown>;

export function handleWorktreeEvent(
  ctx: WorktreeStoreAccessors,
  sessionId: string,
  action: string,
  payload: unknown,
): void {
  const value: Payload = payload && typeof payload === "object" ? (payload as Payload) : {};
  const payloadString = (key: string): string | null => stringIn(value, key);

  switch (action) {
    case "worktree.creating":
      ctx.set(
        updateSession(ctx.get(), sessionId, {
          worktreeStatus: "creating",
          worktreeBranch: payloadString("branch"),
          worktreePath: payloadString("path"),
          worktreeBase: payloadString("base"),
          worktreeReused: value.reused === true,
          worktreeError: null,
        }),
      );
      break;
    case "worktree.created":
      worktreeCreated(ctx, sessionId, value);
      break;
    case "worktree.setup_running":
      ctx.set(
        updateSession(ctx.get(), sessionId, {
          worktreeStatus: "setup_running",
          worktreeError: null,
          ...setupRunState(ctx.getSession(sessionId), parseSetupRun(value.run)),
          worktreeSetupOutput: [],
        }),
      );
      break;
    case "worktree.setup_output": {
      const line = payloadString("line");
      if (line) setupPrinted(ctx, sessionId, line, value.replace === true);
      break;
    }
    case "worktree.ready":
      worktreeReady(ctx, sessionId, value);
      break;
    case "worktree.setup_error": {
      const output = payloadString("output");
      const run = parseSetupRun(value.run);
      refetchFeatureSettings(value.feature_id);
      ctx.set(
        updateSession(ctx.get(), sessionId, {
          worktreeStatus: value.stage === "create" ? "create_error" : "setup_error",
          worktreeError: payloadString("error") ?? payloadString("message"),
          ...(run ? setupRunState(ctx.getSession(sessionId), run) : {}),
          ...(output != null ? { worktreeSetupOutput: output ? [output] : [] } : {}),
        }),
      );
      break;
    }
    case "branch.creating":
      ctx.set(
        updateSession(ctx.get(), sessionId, {
          projectBranch: { created: false, base: payloadString("base"), name: null },
        }),
      );
      break;
    case "branch.created":
      nameProjectBranch(ctx, sessionId, payloadString("branch"));
      break;
  }
}

function stringIn(value: Payload, key: string): string | null {
  const field = value[key];
  return typeof field === "string" ? field : null;
}

/** Said again each time the session is initialized: what is known of its setup stands then. */
function worktreeCreated(ctx: WorktreeStoreAccessors, sessionId: string, value: Payload): void {
  const session = ctx.getSession(sessionId);
  const path = stringIn(value, "path");
  const known =
    path !== null && path === session.worktreePath && isPastCreation(session.worktreeStatus);
  invalidateWorktreeQueries();
  // The worktree was just recorded in the feature's settings, which the
  // header reads its branch from.
  refetchFeatureSettings(value.feature_id);
  ctx.set(
    updateSession(ctx.get(), sessionId, {
      worktreeStatus: known ? session.worktreeStatus : "created",
      worktreeBranch: stringIn(value, "branch"),
      worktreePath: path,
      worktreeBase: stringIn(value, "base") ?? session.worktreeBase,
    }),
  );
}

function isPastCreation(status: WorktreeStatus): boolean {
  return status === "setup_running" || status === "ready" || status === "setup_error";
}

/**
 * `run`, and the command it is on. Its log is saved after it is sent, so what
 * this device already saw of the same run can be ahead.
 */
function setupRunState(
  session: SessionEntry,
  run: WorktreeSetupRun | null,
): Pick<SessionEntry, "worktreeSetupRun" | "worktreeSetupReached"> {
  const same = run !== null && run.startedAtMs === session.worktreeSetupRun?.startedAtMs;
  const seen = same ? session.worktreeSetupReached : -1;
  return { worktreeSetupRun: run, worktreeSetupReached: Math.max(run?.reached ?? -1, seen) };
}

/** `snapshot`: the log so far, which may lack its start; the run says how far it is. */
function setupPrinted(
  ctx: WorktreeStoreAccessors,
  sessionId: string,
  line: string,
  snapshot: boolean,
): void {
  const { worktreeSetupRun, worktreeSetupReached, worktreeSetupOutput } = ctx.getSession(sessionId);
  const commands = worktreeSetupRun?.commands ?? [];
  ctx.set(
    updateSession(
      ctx.get(),
      sessionId,
      snapshot
        ? { worktreeSetupOutput: [line] }
        : {
            worktreeSetupOutput: [...worktreeSetupOutput, line],
            worktreeSetupReached: setupCommandReached(commands, worktreeSetupReached, line),
          },
    ),
  );
}

function worktreeReady(ctx: WorktreeStoreAccessors, sessionId: string, value: Payload): void {
  const session = ctx.getSession(sessionId);
  // Here with its end, so the time it took does not show up after the rest.
  // Null says nothing ran, not even what failed before a retry.
  const run = "run" in value ? parseSetupRun(value.run) : session.worktreeSetupRun;
  // Said again each time the session is initialized: nothing new to read then.
  const known =
    session.worktreeStatus === "ready" && run?.endedAtMs === session.worktreeSetupRun?.endedAtMs;
  if (!known) refetchFeatureSettings(value.feature_id);
  ctx.set(
    updateSession(ctx.get(), sessionId, {
      worktreeStatus: "ready",
      worktreeError: null,
      worktreeSetupRun: run,
      ...(run === null ? { worktreeSetupOutput: [] } : {}),
    }),
  );
}

function nameProjectBranch(
  ctx: WorktreeStoreAccessors,
  sessionId: string,
  name: string | null,
): void {
  const base = ctx.getSession(sessionId).projectBranch?.base ?? null;
  ctx.set(updateSession(ctx.get(), sessionId, { projectBranch: { created: true, base, name } }));
}

function refetchFeatureSettings(featureId: unknown): void {
  if (typeof featureId !== "number") return;
  void queryClient.invalidateQueries({ queryKey: getGetFeatureSettingsQueryKey(featureId) });
}
