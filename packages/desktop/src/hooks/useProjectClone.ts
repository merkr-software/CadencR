import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  lostJobText,
  startFailureText,
  type CloneFailureText,
} from "@/lib/project-clone";

/** How often a running clone job is polled. */
const POLL_MS = 500;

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

/**
 * Drives one `POST /api/projects/clone` job: start, poll, cancel. The state
 * follows the service only — a cancel shows "cancelling" until the job
 * itself reports it stopped. A failed poll keeps the job and keeps polling
 * ("tracking lost") until the service answers again; a job the service lost
 * (it restarted) ends as failed, so the dialog can close. `onDone` runs once
 * per finished job.
 */
export function useProjectClone(onDone: (job: CloneJob) => void) {
  const queryClient = useQueryClient();
  const [jobId, setJobId] = useState<string | null>(null);
  /** A typed clone error, or the raw failure of the request. */
  const [startError, setStartError] = useState<CloneError | Error | null>(null);
  const { mutate: startClone, reset: resetStart, isPending: starting } = useCloneProject();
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
          ? POLL_MS
          : false,
    },
  });
  const job = jobId === null ? undefined : jobQuery.data;

  const begin = useCallback(
    (remoteUrl: string) => {
      setStartError(null);
      setJobId(null);
      resetCancel();
      startClone(
        { data: { remote_url: remoteUrl.trim() } },
        {
          onSuccess: (started) => {
            // The service's own answer: seed the poll with it.
            queryClient.setQueryData(getGetCloneJobQueryKey(started.job_id), started);
            setJobId(started.job_id);
          },
          onError: (error) => setStartError(cloneErrorFromResponse(error) ?? error),
        },
      );
    },
    [queryClient, resetCancel, startClone],
  );

  const stop = useCallback(() => {
    if (jobId !== null) cancelJob({ jobId });
  }, [cancelJob, jobId]);

  const reset = useCallback(() => {
    setStartError(null);
    setJobId(null);
    resetStart();
    resetCancel();
  }, [resetCancel, resetStart]);

  const reported = useRef<string | null>(null);
  useEffect(() => {
    if (job?.status !== "succeeded" || reported.current === job.job_id) return;
    reported.current = job.job_id;
    onDone(job);
  }, [job, onDone]);

  const state = useMemo((): ProjectCloneState => {
    if (starting) return { kind: "starting" };
    if (startError instanceof Error) {
      return {
        kind: "failed",
        error: genericCloneError(startError),
        job: null,
        text: startFailureText(),
      };
    }
    if (startError) return { kind: "failed", error: startError, job: null };
    if (isCloneJobGone(jobQuery.error))
      return {
        kind: "failed",
        error: genericCloneError(null),
        job: job ?? null,
        text: lostJobText(),
      };
    if (!job && jobQuery.error) {
      return {
        kind: "failed",
        error: genericCloneError(jobQuery.error),
        job: null,
        text: startFailureText(),
      };
    }
    if (!job) return jobId === null ? { kind: "idle" } : { kind: "starting" };
    if (job.status === "running") {
      return {
        kind: "running",
        job,
        cancelling: cancelPending || cancelSent,
        trackingLost: jobQuery.error !== null,
      };
    }
    if (job.status === "succeeded") return { kind: "done", job };
    return { kind: "failed", error: job.error ?? genericCloneError(null), job };
  }, [cancelPending, cancelSent, job, jobId, jobQuery.error, starting, startError]);

  return useMemo(
    () => ({ state, begin, stop, reset, cancelError }),
    [begin, cancelError, reset, state, stop],
  );
}
