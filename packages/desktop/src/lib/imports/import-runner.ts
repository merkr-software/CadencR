import type { QueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/toast";
import {
  getImportJob,
  getListProviderConversationsQueryKey,
  startProviderImport,
  type ImportJobState,
} from "@/api/generated";
import { apiErrorMessage } from "@/lib/api-errors";
import { invalidateFeatureLists } from "@/lib/featureUpdated";
import { translateUi } from "@/lib/i18n/ui";
import {
  importRunTotals,
  isImportRunWatched,
  isRunActive,
  setImportRun,
  updateImportJob,
  useImportRunStore,
  type ImportRunJob,
} from "@/stores/import-run-store";
import type { ImportCandidate } from "./import-candidates";

const POLL_INTERVAL_MS = 750;
/** A read that fails is tried again: the job goes on in the service. */
const MAX_FAILED_READS = 5;

let lastRunId = 0;

/** Imports the conversations, one job per provider, and follows them to the end. */
export function startImportRun(
  client: QueryClient,
  projectId: number,
  candidates: readonly ImportCandidate[],
): void {
  if (candidates.length === 0 || isRunActive(currentRun(projectId))) return;
  const jobs = new Map<string, ImportRunJob>();
  for (const { provider, conversation } of candidates) {
    const session = { id: conversation.source_session_id, title: conversation.title };
    const job = jobs.get(provider) ?? newJob(provider);
    jobs.set(provider, { ...job, sessions: [...job.sessions, session] });
  }
  lastRunId += 1;
  setImportRun(projectId, { id: lastRunId, jobs: [...jobs.values()] });
  for (const job of jobs.values()) void runJob(client, projectId, lastRunId, job);
}

/** Starts again a job that failed. What it had imported before is only skipped. */
export function retryImportJob(client: QueryClient, projectId: number, provider: string): void {
  const run = currentRun(projectId);
  const failed = run?.jobs.find((job) => job.provider === provider && job.phase === "failed");
  if (!run || !failed) return;
  const job = { ...newJob(provider), sessions: failed.sessions };
  updateImportJob(projectId, run.id, provider, job);
  void runJob(client, projectId, run.id, job);
}

function currentRun(projectId: number) {
  return useImportRunStore.getState().runs[projectId];
}

function newJob(provider: string): ImportRunJob {
  return {
    provider,
    sessions: [],
    phase: "running",
    completed: 0,
    imported: [],
    skipped: [],
    error: null,
  };
}

async function runJob(
  client: QueryClient,
  projectId: number,
  runId: number,
  { provider, sessions }: ImportRunJob,
): Promise<void> {
  const update = (change: Partial<ImportRunJob>): void =>
    updateImportJob(projectId, runId, provider, change);
  try {
    const { job_id: jobId } = await startProviderImport(projectId, provider, {
      session_ids: sessions.map(({ id }) => id),
    });
    await followJob(jobId, ({ status, completed, imported, skipped }) =>
      update({ phase: status, completed, imported, skipped }),
    );
  } catch (error) {
    const fallback = translateUi("conversation.import.startFailed", "The import failed");
    update({ phase: "failed", error: apiErrorMessage(error, fallback) });
  }
  // A failed job may have imported some of its conversations too.
  void invalidateFeatureLists(client, projectId);
  void client.invalidateQueries({
    queryKey: getListProviderConversationsQueryKey(projectId, provider),
  });
  announceEnd(projectId, runId);
}

/** Reads the job until it is over; throws once its state cannot be read any more. */
async function followJob(jobId: string, onState: (state: ImportJobState) => void): Promise<void> {
  let failedReads = 0;
  for (;;) {
    try {
      const state = await getImportJob(jobId);
      failedReads = 0;
      onState(state);
      if (state.status === "done") return;
    } catch (error) {
      failedReads += 1;
      if (failedReads >= MAX_FAILED_READS) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

/** Says how the run ended, once, when nothing on screen shows it. */
function announceEnd(projectId: number, runId: number): void {
  const run = currentRun(projectId);
  if (run?.id !== runId || isRunActive(run) || isImportRunWatched(projectId)) return;
  const { imported, skipped, failed } = importRunTotals(run);
  const importedText = translateUi("conversation.import.importedCount", {
    count: imported,
    defaultValue_one: "{{count}} conversation imported",
    defaultValue_other: "{{count}} conversations imported",
  });
  const missing = skipped + failed;
  const description =
    missing > 0
      ? translateUi("conversation.import.notImportedCount", {
          count: missing,
          defaultValue_one: "{{count}} not imported",
          defaultValue_other: "{{count}} not imported",
        })
      : undefined;
  if (failed > 0) toast.error(importedText, { scope: { projectId }, description });
  else if (imported > 0) toast.success(importedText, { scope: { projectId }, description });
  else toast.warning(importedText, { scope: { projectId }, description });
}
