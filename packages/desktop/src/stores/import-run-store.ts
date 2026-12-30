import { useEffect } from "react";
import { create } from "zustand";
import type { ImportedRecord, SkippedRecord } from "@/api/generated";

interface ImportRunSession {
  id: string;
  title: string;
}

/** The part of a run one provider imports: the import API takes one provider per job. */
export interface ImportRunJob {
  provider: string;
  sessions: readonly ImportRunSession[];
  /** `failed`: refused, or lost track of. Its message is in `error`. */
  phase: "running" | "done" | "failed";
  completed: number;
  imported: readonly ImportedRecord[];
  skipped: readonly SkippedRecord[];
  error: string | null;
}

/** One click on Import, whatever the number of providers behind it. */
export interface ImportRun {
  id: number;
  jobs: readonly ImportRunJob[];
}

interface ImportRunState {
  /** The latest run of each project, kept once over until dismissed or replaced. */
  runs: Readonly<Record<number, ImportRun>>;
}

/**
 * Outside the components: an import goes on, and its result waits, while the
 * page or the onboarding step that started it is closed. Written by
 * `lib/imports/import-runner.ts` from the service's answers only.
 */
export const useImportRunStore = create<ImportRunState>()(() => ({ runs: {} }));

export function setImportRun(projectId: number, run: ImportRun): void {
  useImportRunStore.setState(({ runs }) => ({ runs: { ...runs, [projectId]: run } }));
}

export function updateImportJob(
  projectId: number,
  runId: number,
  provider: string,
  change: Partial<ImportRunJob>,
): void {
  useImportRunStore.setState(({ runs }) => {
    const run = runs[projectId];
    if (run?.id !== runId) return { runs };
    const jobs = run.jobs.map((job) => (job.provider === provider ? { ...job, ...change } : job));
    return { runs: { ...runs, [projectId]: { ...run, jobs } } };
  });
}

export function dismissImportRun(projectId: number): void {
  useImportRunStore.setState(({ runs }) => {
    const { [projectId]: _dismissed, ...others } = runs;
    return { runs: others };
  });
}

export function isRunActive(run: ImportRun | undefined): boolean {
  return run?.jobs.some((job) => job.phase === "running") ?? false;
}

export interface ImportRunTotals {
  total: number;
  completed: number;
  imported: number;
  skipped: number;
  /** Conversations of the jobs that failed as a whole. */
  failed: number;
}

export function importRunTotals({ jobs }: ImportRun): ImportRunTotals {
  const totals = { total: 0, completed: 0, imported: 0, skipped: 0, failed: 0 };
  for (const job of jobs) {
    totals.total += job.sessions.length;
    totals.completed += job.completed;
    totals.imported += job.imported.length;
    totals.skipped += job.skipped.length;
    if (job.phase === "failed") totals.failed += job.sessions.length;
  }
  return totals;
}

const watchers = new Map<number, number>();

/** Whether a view on screen shows this project's run, so its end needs no toast. */
export function isImportRunWatched(projectId: number): boolean {
  return (watchers.get(projectId) ?? 0) > 0;
}

/** A project's run, and the promise that the caller shows it while `visible`. */
export function useImportRun(projectId: number, visible = true): ImportRun | undefined {
  useEffect(() => {
    if (!visible) return;
    watchers.set(projectId, (watchers.get(projectId) ?? 0) + 1);
    return () => {
      watchers.set(projectId, (watchers.get(projectId) ?? 1) - 1);
    };
  }, [projectId, visible]);
  return useImportRunStore((state) => state.runs[projectId]);
}
