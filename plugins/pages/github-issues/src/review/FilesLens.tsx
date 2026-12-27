import { useEffect, useMemo, useState, type ReactElement } from "react";
import { FileDiff as FileDiffIcon } from "lucide-react";
import { useStorage } from "@cadencr/tab-sdk/react";
import type { PluginPullDetail, PluginPullThread, PullFinding } from "@cadencr/tab-sdk/api";
import { EmptyState, Skeleton } from "@cadencr/tab-kit";

import { FileCard } from "@/diff/FileCard";
import { useKeys } from "@/lib/keys";
import { hasNewCommits } from "@/pulls/status";
import { Failure, FailureLine } from "@/ui/Failure";
import { LoadMore } from "@/ui/rows";
import { NO_NOTES } from "./anchors";
import { useReviewTools } from "./context";
import { FileRail } from "./FileRail";
import { FilesBar } from "./FilesBar";
import { stopsOf, threadSelector, type Stop } from "./stops";
import { StrayNotes } from "./StrayNotes";
import { useChanges, type Changes, type Problem } from "./useChanges";
import { useGoTo, type GoTo } from "./useGoTo";
import { useReadFiles, type ReadFiles } from "./useReadFiles";
import { useStops } from "./useStops";

export type StartAt = "first-remark" | { thread: PluginPullThread };

export interface FilesLensProps {
  detail: PluginPullDetail;
  threads: PluginPullThread[];
  findings: PullFinding[];
  /** Where the reader wants to be when it opens. */
  startAt: StartAt | null;
  /** What could not be read about these files. */
  problems: Problem[];
  /** The pull request has other commits than those on screen. `unread`: none of them was shown. */
  onNewCommits: (unread: boolean) => void;
}

export function FilesLens({
  detail,
  threads,
  findings,
  startAt,
  problems,
  onNewCommits,
}: FilesLensProps): ReactElement {
  const { store } = useReviewTools();
  const reviewed = hasNewCommits(detail) ? (detail.viewer.review?.head_sha ?? null) : null;
  const [partial, setPartial] = useState(false);
  const recent = partial && reviewed !== null;
  const changes = useChanges(threads, findings, { sha: reviewed, on: recent });
  const { shown, files, whole, notes, strays } = changes;
  const { error, loading } = shown;
  const pushed = error?.kind === "new-commits";
  useEffect(() => {
    if (pushed) onNewCommits(files.length === 0);
    // Once each time it is found out.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error]);

  const read = useReadFiles(whole);
  const { isViewed, onViewed } = read;
  const { goTo, stops, place, step } = useMoves(changes, read, startAt, store.loading);
  const { scroller, onScroll, current, wanted, go } = goTo;
  const { split, setSplit } = useSplit();

  if (store.error) return <Failure error={store.error} onRetry={store.retry} />;
  if (error && files.length === 0)
    return <Failure error={error} onRetry={pushed ? () => onNewCommits(true) : shown.retry} />;
  if (loading || store.loading) return <FilesSkeleton />;
  const rail = (
    <FileRail files={files} notes={notes} viewed={isViewed} current={current} onGo={go} />
  );
  return (
    <div className="flex h-full flex-col">
      <FilesBar
        viewed={files.filter(isViewed).length}
        total={files.length}
        rail={rail}
        since={reviewed ? { on: partial, onChange: setPartial } : null}
        split={split}
        onSplit={setSplit}
        stops={stops.length}
        at={place}
        onStep={step}
      />
      <Problems problems={[...problems, ...changes.problems, ...readProblems(read)]} />
      <div className="flex min-h-0 flex-1">
        <div className="hidden w-64 shrink-0 overflow-y-auto border-r border-border @4xl:block">
          {rail}
        </div>
        <div
          ref={scroller}
          data-scroller
          onScroll={onScroll}
          className="relative flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-24"
        >
          {/* A sticky header needs its room above, or it hides the first line. */}
          <div className="-mb-4 h-4 shrink-0" />
          {files.length === 0 && (
            <EmptyState icon={<FileDiffIcon aria-hidden />} title="No file changed" />
          )}
          {files.map((file) => (
            <div key={file.path} className="shrink-0">
              <FileCard
                file={file}
                whole={whole.get(file.path) ?? null}
                notes={notes.get(file.path) ?? NO_NOTES}
                viewed={isViewed(file)}
                onViewed={onViewed}
                split={split}
                partial={recent}
                url={detail.url}
                wanted={file.path === wanted}
              />
            </div>
          ))}
          {shown.hasMore && <LoadMore loading={shown.loadingMore} onLoad={shown.loadMore} />}
          <StrayNotes paths={strays} notes={notes} />
        </div>
      </div>
    </div>
  );
}

/** Everything that moves the reader: the keys, what is left to read, and where they start. */
function useMoves(
  { shown, files, notes, strays }: Changes,
  { isViewed, onViewed }: ReadFiles,
  startAt: StartAt | null,
  /** The draft is still being read. */
  loading: boolean,
): {
  goTo: GoTo;
  stops: Stop[];
  place: number | null;
  step: (by: 1 | -1) => void;
} {
  const stops = useMemo(
    () => stopsOf([...files.map(({ path }) => path), ...strays], notes),
    [files, notes, strays],
  );
  const goTo = useGoTo(files[0]?.path ?? null);
  const { current, go } = goTo;
  const { place, step } = useStops(stops, go);
  const ready = !shown.loading && !loading && files.length > 0;
  useOnce(ready && startAt !== null && (startAt !== "first-remark" || stops.length > 0), () => {
    if (startAt === "first-remark") step(1);
    else if (startAt) go(startAt.thread.path, threadSelector(startAt.thread.id));
  });

  const toFile = (by: 1 | -1): false | void => {
    const next = files[files.findIndex(({ path }) => path === current) + by];
    if (!next) return false;
    go(next.path);
  };
  useKeys({
    n: () => step(1),
    p: () => step(-1),
    j: () => toFile(1),
    k: () => toFile(-1),
    v: () => {
      const file = files.find(({ path }) => path === current);
      if (!file) return false;
      onViewed(file, !isViewed(file));
    },
  });
  return { goTo, stops, place, step };
}

const readProblems = ({ error, retry }: ReadFiles): Problem[] => (error ? [{ error, retry }] : []);

function useSplit(): { split: boolean; setSplit: (split: boolean) => void } {
  const { value, set } = useStorage<"unified" | "split">("diff-view", "unified");
  // A preference only: the view changes even when it cannot be kept.
  return {
    split: value === "split",
    setSplit: (split) => void set(split ? "split" : "unified").catch(console.error),
  };
}

function Problems({ problems }: { problems: Problem[] }): ReactElement[] {
  // One failure often stops several requests: it is said once.
  const byMessage = new Map(problems.map((problem) => [problem.error.message, problem]));
  return [...byMessage.values()].map(({ error, retry }) => (
    <div key={error.message} className="border-b border-border px-4 py-1.5">
      <FailureLine error={error} onRetry={retry} />
    </div>
  ));
}

/** Once, when the page opens on something to read. */
function useOnce(ready: boolean, start: () => void): void {
  const [started, setStarted] = useState(false);
  useEffect(() => {
    if (!ready || started) return;
    setStarted(true);
    // The files must be on screen before one is gone to.
    const frame = requestAnimationFrame(start);
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);
}

function FilesSkeleton(): ReactElement {
  return (
    <div role="status" aria-label="Loading the changes" className="flex flex-col gap-4 p-4">
      {[5, 8, 3].map((lines) => (
        <div key={lines} className="flex flex-col gap-2 rounded-lg border border-border p-4">
          <Skeleton className="mb-2 h-4 w-72" />
          {Array.from({ length: lines }, (_, index) => (
            <Skeleton
              key={index}
              className="h-3"
              style={{ width: `${90 - ((index * 17) % 45)}%` }}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
