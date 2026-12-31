/**
 * Reads and mutates schedules.
 *
 * Scheduling is server-side, so this holds no optimistic state (per the
 * no-optimistic-updates rule): every mutation re-reads from the backend. A
 * schedule firing changes the row without any client action, and the server
 * says so directly — `app/schedule_event`, handled in
 * `session-status-handlers.ts`. The slow poll below is only the fallback for
 * when that socket is down.
 */
import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import type { ToastScope } from "@/lib/toast/types";
import {
  useCreateSchedule,
  useDeleteSchedule,
  useListSchedules,
  useRunSchedule,
  useSetScheduleEnabled,
  useUpdateSchedule,
  type ListSchedulesParams,
  type SaveScheduleRequest,
  type Schedule,
} from "@/api/generated";
import { apiErrorMessage } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import { invalidateScheduleLists } from "@/lib/schedules/invalidate";
import { isActive } from "@/lib/schedules/status";

export interface ScheduleList {
  schedules: Schedule[];
  isLoading: boolean;
  /** The list was read at least once: an empty one means there are none. */
  isRead: boolean;
  /** An attempt to read it ended, one way or the other. */
  isFetched: boolean;
  /** Why the list was never read, or null. */
  error: unknown;
  refetch: () => void;
}

export interface UseSchedulesResult extends ScheduleList {
  isMutating: boolean;
  save: (body: SaveScheduleRequest, id?: number) => Promise<Schedule>;
  remove: (id: number) => Promise<void>;
  setEnabled: (id: number, enabled: boolean) => Promise<void>;
  runNow: (schedule: Schedule) => Promise<void>;
}

/**
 * Safety net, not the mechanism.
 *
 * A run reaches us as a push, so this exists only to close the window where
 * that socket is down. It replaced a ramp that tightened to 10s near a
 * deadline: `SchedulesSidebarLink` is mounted app-wide, so that was a request
 * every ten seconds, forever, for anyone holding an upcoming schedule.
 *
 * Still gated on having something armed — a list of finished rules can't change
 * on its own. `Array.isArray` rather than a truthiness check, matching how
 * `useScheduleList` reads the same cache entry: react-query hands this whatever
 * is cached, which isn't guaranteed to be the list yet.
 */
function pollInterval(schedules: Schedule[] | undefined): number | false {
  return Array.isArray(schedules) && schedules.some(isActive) ? 60_000 : false;
}

/** The read half, for surfaces that only display schedules (a count, a banner)
 *  and would otherwise pay for five mutation hooks they never call. */
export function useScheduleList(params: ListSchedulesParams = {}, enabled = true): ScheduleList {
  // Referentially stable across renders so the query key (and therefore the
  // cache entry shared with every other consumer) doesn't churn.
  const key = useMemo(
    () => ({ feature_id: params.feature_id, project_id: params.project_id }),
    [params.feature_id, params.project_id],
  );
  const query = useListSchedules(key, {
    query: { enabled, refetchInterval: (query) => pollInterval(query.state.data) },
  });
  const { data, isLoading, isFetched, refetch } = query;
  const error = data === undefined ? query.error : null;
  return useMemo(
    () => ({
      schedules: Array.isArray(data) ? data : [],
      isLoading,
      isRead: data !== undefined,
      isFetched,
      error,
      refetch: () => void refetch(),
    }),
    [data, error, isFetched, isLoading, refetch],
  );
}

/**
 * Fire a mutation from an event handler that has nothing to do with the result.
 *
 * The mutations below rethrow so callers that *do* care (the editor dialog,
 * which stays open on failure) can await them. A `void`-ed call would leave that
 * rejection unhandled — console noise in the app, a failed run in Vitest — even
 * though `run` has already shown the user the toast. This consumes it, and only
 * it: the reporting has already happened, so nothing is being swallowed.
 */
export function fireAndForget(promise: Promise<unknown>): void {
  void promise.catch(() => {});
}

const mutationFailure = {
  save: (error: string) =>
    translateUi("schedule.list.mutations.saveFailed", "Could not save the schedule: {{error}}", {
      error,
    }),
  delete: (error: string) =>
    translateUi(
      "schedule.list.mutations.deleteFailed",
      "Could not delete the schedule: {{error}}",
      { error },
    ),
  resume: (error: string) =>
    translateUi(
      "schedule.list.mutations.resumeFailed",
      "Could not resume the schedule: {{error}}",
      { error },
    ),
  pause: (error: string) =>
    translateUi("schedule.list.mutations.pauseFailed", "Could not pause the schedule: {{error}}", {
      error,
    }),
  run: (error: string) =>
    translateUi("schedule.list.mutations.runFailed", "Could not run the schedule: {{error}}", {
      error,
    }),
};

function unknownError(): string {
  return translateUi("common.unknownError", "Unknown error");
}

/** Where the schedule runs: a conversation, or the project it starts them in. */
function scheduleScope({ target }: Pick<Schedule, "target">): ToastScope {
  return { projectId: target.project_id, featureId: target.feature_id };
}

/** Every mutation shares this shape: run it, refresh every list variant, and
 *  surface a failure as a toast rather than a silent no-op. */
async function run<T>(
  action: keyof typeof mutationFailure,
  invalidate: () => void,
  call: () => Promise<T>,
  scope?: ToastScope,
): Promise<T> {
  try {
    const result = await call();
    invalidate();
    return result;
  } catch (error) {
    toast.error(mutationFailure[action](apiErrorMessage(error, unknownError())), { scope });
    throw error;
  }
}

/** The write half: every mutation, each re-reading the list on success. */
function useScheduleMutations(): Omit<UseSchedulesResult, keyof ScheduleList> {
  const queryClient = useQueryClient();

  const createMutation = useCreateSchedule();
  const updateMutation = useUpdateSchedule();
  const deleteMutation = useDeleteSchedule();
  const enabledMutation = useSetScheduleEnabled();
  const runMutation = useRunSchedule();

  // Shared with the `schedule_event` push handler, so a "Run now" click and the
  // broadcast it triggers collapse into one refetch instead of racing.
  const invalidate = useCallback(() => {
    invalidateScheduleLists(queryClient);
  }, [queryClient]);

  const save = useCallback(
    (data: SaveScheduleRequest, id?: number): Promise<Schedule> => {
      const write = () =>
        id ? updateMutation.mutateAsync({ id, data }) : createMutation.mutateAsync({ data });
      return run("save", invalidate, write, scheduleScope(data));
    },
    [createMutation, invalidate, updateMutation],
  );

  const remove = useCallback(
    async (id: number): Promise<void> => {
      await run("delete", invalidate, () => deleteMutation.mutateAsync({ id }));
    },
    [deleteMutation, invalidate],
  );

  const setEnabled = useCallback(
    async (id: number, enabled: boolean): Promise<void> => {
      await run(enabled ? "resume" : "pause", invalidate, () =>
        enabledMutation.mutateAsync({ id, data: { enabled } }),
      );
    },
    [enabledMutation, invalidate],
  );

  // A manual run reports its own failure in the response body rather than an
  // HTTP error (the schedule itself is fine — this attempt wasn't), so the
  // success path has to check it too.
  const runNow = useCallback(
    async (schedule: Schedule): Promise<void> => {
      const scope = scheduleScope(schedule);
      const start = () => runMutation.mutateAsync({ id: schedule.id });
      const result = await run("run", invalidate, start, scope);
      if (result.ran) {
        // An action run only reports that it started: its output streams into
        // the conversation, and it may never exit.
        toast.success(
          schedule.target.kind === "custom_action"
            ? translateUi("schedule.list.mutations.actionStarted", "Action started.")
            : translateUi("schedule.list.mutations.scheduleSent", "Schedule sent."),
          { scope },
        );
      } else if (result.condition_passed) {
        // Not a failure: the check is the thing being tested.
        toast.success(
          translateUi(
            "schedule.list.mutations.commandPassed",
            "The command passed — nothing to send.",
          ),
          { scope },
        );
      } else {
        toast.error(
          translateUi(
            "schedule.list.mutations.attemptFailed",
            "The schedule could not run: {{error}}",
            {
              error: result.error ?? unknownError(),
            },
          ),
          { scope },
        );
      }
    },
    [invalidate, runMutation],
  );

  return useMemo(
    () => ({
      isMutating:
        createMutation.isPending ||
        updateMutation.isPending ||
        deleteMutation.isPending ||
        enabledMutation.isPending ||
        runMutation.isPending,
      save,
      remove,
      setEnabled,
      runNow,
    }),
    [
      createMutation.isPending,
      deleteMutation.isPending,
      enabledMutation.isPending,
      remove,
      runMutation.isPending,
      runNow,
      save,
      setEnabled,
      updateMutation.isPending,
    ],
  );
}

export function useSchedules(params: ListSchedulesParams = {}, enabled = true): UseSchedulesResult {
  const list = useScheduleList(params, enabled);
  const mutations = useScheduleMutations();
  return useMemo(() => ({ ...list, ...mutations }), [list, mutations]);
}
