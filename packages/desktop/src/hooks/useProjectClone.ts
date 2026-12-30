import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetCloneJobQueryKey,
  useCancelCloneJob,
  useCloneProject,
  useGetCloneJob,
  type CloneError,
  type CloneJob,
} from "@/api/generated";
import {
  cloneErrorFromResponse,
  genericCloneError,
  isCloneJobGone,
  CLONE_POLL_MS,
  lostJobText,
  startFailureText,
  type CloneFailureText,
} from "@/lib/project-clone";

export type ProjectCloneState =
  | { kind: "idle" }
  | { kind: "starting" }
  /**
   * `trackingLost`: the last poll failed (the service or the network is out);
   * the progress shown is the last one known, polling goes on, and the job
   * keeps running on its machine.
   */
  | { kind: "running"; job: CloneJob; cancelling: boolean; trackingLost: boolean }
  /** `text`: the summary and hint when the client, not the clone, failed. */
  | { kind: "failed"; error: CloneError; job: CloneJob | null; text?: CloneFailureText }
  | { kind: "done"; job: CloneJob };

type CloneAttempt =
  | { kind: "starting" }
  | { kind: "rejected"; error: CloneError | Error }
  | { kind: "tracking"; jobId: string; onDone: (job: CloneJob) => void };

/**
 * Drives one `POST /api/projects/clone` job: start, poll, cancel. The state
 * follows the service only — a cancel shows "cancelling" until the job
 * itself reports it stopped. A failed poll keeps the job and keeps polling
 * ("tracking lost") until the service answers again; a job the service lost
 * (it restarted) ends as failed, so the dialog can close. `onDone` runs once
 * per finished job.
 */
export function useProjectClone() {
  const queryClient = useQueryClient();
  const [attempt, setAttempt] = useState<CloneAttempt | null>(null);
  // Lock synchronously so a second submit cannot replace the job being tracked.
  const canBegin = useRef(true);
  const jobId = attempt?.kind === "tracking" ? attempt.jobId : null;
  const { mutate: startClone, reset: resetStart } = useCloneProject();
  const {
    mutate: cancelJob,
    reset: resetCancel,
    isPending: cancelPending,
    isSuccess: cancelSent,
    error: cancelError,
  } = useCancelCloneJob();
  const jobQuery = useGetCloneJob(jobId ?? "", {
    query: {
      enabled: jobId !== null,
      // A job the service no longer knows never comes back: stop asking.
      refetchInterval: (query) =>
        query.state.data?.status === "running" && !isCloneJobGone(query.state.error)
          ? CLONE_POLL_MS
          : false,
    },
  });
  const job = jobId === null ? undefined : jobQuery.data;

  const begin = useCallback(
    (remoteUrl: string, onDone: (job: CloneJob) => void) => {
      if (!canBegin.current) return;
      canBegin.current = false;
      setAttempt({ kind: "starting" });
      resetCancel();
      startClone(
        { data: { remote_url: remoteUrl.trim() } },
        {
          onSuccess: (started) => {
            // The service's own answer: seed the poll with it.
            queryClient.setQueryData(getGetCloneJobQueryKey(started.job_id), started);
            setAttempt({ kind: "tracking", jobId: started.job_id, onDone });
          },
          onError: (error) =>
            setAttempt({ kind: "rejected", error: cloneErrorFromResponse(error) ?? error }),
        },
      );
    },
    [queryClient, resetCancel, startClone],
  );

  const stop = useCallback(() => {
    if (jobId !== null) cancelJob({ jobId });
  }, [cancelJob, jobId]);

  const reset = useCallback(() => {
    canBegin.current = true;
    setAttempt(null);
    resetStart();
    resetCancel();
  }, [resetCancel, resetStart]);

  const reported = useRef<string | null>(null);
  useEffect(() => {
    if (attempt?.kind !== "tracking" || job?.status !== "succeeded") return;
    if (reported.current === job.job_id) return;
    reported.current = job.job_id;
    attempt.onDone(job);
  }, [attempt, job]);

  const cancelling = cancelPending || cancelSent;
  const state = useMemo(
    () => resolveCloneState(attempt, job, jobQuery.error, cancelling),
    [attempt, cancelling, job, jobQuery.error],
  );

  useLayoutEffect(() => {
    if (state.kind === "failed") canBegin.current = true;
  }, [state]);

  return useMemo(
    () => ({ state, begin, stop, reset, cancelError }),
    [begin, cancelError, reset, state, stop],
  );
}

function resolveCloneState(
  attempt: CloneAttempt | null,
  job: CloneJob | undefined,
  pollError: unknown,
  cancelling: boolean,
): ProjectCloneState {
  if (attempt === null) return { kind: "idle" };
  if (attempt.kind === "starting") return { kind: "starting" };
  if (attempt.kind === "rejected") {
    const { error } = attempt;
    return error instanceof Error
      ? { kind: "failed", error: genericCloneError(error), job: null, text: startFailureText() }
      : { kind: "failed", error, job: null };
  }
  if (isCloneJobGone(pollError)) {
    return {
      kind: "failed",
      error: genericCloneError(null),
      job: job ?? null,
      text: lostJobText(),
    };
  }
  if (!job && pollError) {
    return {
      kind: "failed",
      error: genericCloneError(pollError),
      job: null,
      text: startFailureText(),
    };
  }
  if (!job) return { kind: "starting" };
  if (job.status === "running") {
    return { kind: "running", job, cancelling, trackingLost: pollError !== null };
  }
  if (job.status === "succeeded") return { kind: "done", job };
  return { kind: "failed", error: job.error ?? genericCloneError(null), job };
}
