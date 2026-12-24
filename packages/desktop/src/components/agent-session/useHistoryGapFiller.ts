import { translateUi } from "@/lib/i18n/ui";
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { apiErrorMessage } from "@/lib/api-errors";
import type { HistoryGapFillDirection } from "@/stores/ws-history-gaps";
import type { HistoryGap } from "@/types/agent-stream";
import { useWorkspaceActivity } from "@/components/workspace-pool/workspace-activity";
import {
  HISTORY_GAP_ATTRIBUTE,
  HISTORY_GAP_HAS_ABOVE_ATTRIBUTE,
} from "@/components/transcript-list/gap-rows";
import type { TranscriptScroll } from "@/components/transcript-list/transcript-scroll";

/** `shouldContinue` is read before each page lands; false stops the fill there. */
export type FillHistoryGap = (
  gapId: string,
  direction: HistoryGapFillDirection,
  shouldContinue: () => boolean,
) => Promise<void>;

/** What the transcript's gap rows show and report: the one loading, the ones that failed. */
export interface HistoryGapStatus {
  fillingGapId: string | null;
  /** Why each failed gap did not load, by gap id. */
  failures: ReadonlyMap<string, string>;
  retry: () => void;
  /** A gap row mounted (it entered the mounted rows); returns its unmount. */
  trackRow: (row: HTMLElement) => () => void;
}

interface Target {
  gapId: string;
  direction: HistoryGapFillDirection;
}

/**
 * The mounted gap row nearest the viewport (rows are mounted a screen or so
 * past each edge), and the side to fill it from: the reader's (the row holding
 * their place). Before the reader has scrolled or jumped, only a row actually
 * on screen counts: a conversation being opened does not prefetch. While the
 * view follows the bottom, the reader is the bottom: every gap fills from
 * below, so the rows it adds push it up and away, and the fill stops.
 */
function pickTarget(
  transcript: TranscriptScroll,
  rows: ReadonlySet<HTMLElement>,
  { failed, prefetch }: { failed: ReadonlyMap<string, string>; prefetch: boolean },
): Target | null {
  const viewport = transcript.scroller?.getBoundingClientRect();
  if (!viewport) return null;
  if (viewport.height === 0) return null;
  let best: { row: HTMLElement; gapId: string; rect: DOMRect; distance: number } | null = null;
  for (const row of rows) {
    const gapId = row.getAttribute(HISTORY_GAP_ATTRIBUTE);
    if (!gapId || failed.has(gapId)) continue;
    const rect = row.getBoundingClientRect();
    const distance = Math.max(0, viewport.top - rect.bottom, rect.top - viewport.bottom);
    if ((distance > 0 && !prefetch) || (best && best.distance <= distance)) continue;
    best = { row, gapId, rect, distance };
  }
  if (!best) return null;
  if (transcript.isFollowing() || !best.row.hasAttribute(HISTORY_GAP_HAS_ABOVE_ATTRIBUTE)) {
    return { gapId: best.gapId, direction: "older" };
  }
  const place = transcript.readerRow()?.getBoundingClientRect();
  const below = place !== undefined && best.rect.top > place.top;
  return { gapId: best.gapId, direction: below ? "newer" : "older" };
}

interface GapFillerOptions {
  transcript: TranscriptScroll;
  conversationKey: string | null;
  historyGaps: readonly HistoryGap[];
  onFillGap: FillHistoryGap | undefined;
}

/**
 * The filler's working state, read and written outside React's render cycle.
 * Created once per mount, so every callback closing over it stays stable.
 */
interface FillerState {
  onFillGap: FillHistoryGap | undefined;
  gaps: readonly HistoryGap[];
  rows: Set<HTMLElement>;
  filling: string | null;
  /** Failed gaps (id → why), skipped until `retry` or until another load closes them. */
  failed: Map<string, string>;
  /** A prompt's turn is loading: 0 when none, else its hold's token. */
  paused: number;
  holdCount: number;
  /** The view moved since the conversation opened. */
  engaged: boolean;
  generation: number;
  frame: number;
}

function useFillerState({ historyGaps, onFillGap }: GapFillerOptions): FillerState {
  const [state] = useState<FillerState>(() => ({
    onFillGap,
    gaps: historyGaps,
    rows: new Set(),
    filling: null,
    failed: new Map(),
    paused: 0,
    holdCount: 0,
    engaged: false,
    generation: 0,
    frame: 0,
  }));
  state.onFillGap = onFillGap;
  state.gaps = historyGaps;
  return state;
}

/**
 * Fills history gaps as they come near the viewport, one page run at a time.
 * Nothing waits for a click: whenever the reader scrolls, a gap row mounts, a
 * fill lands or a jump settles, the nearest mounted gap row is filled from the
 * reader's side, until none is left among the mounted rows. A reader
 * therefore never reaches a gap they can't see past, whichever way they came.
 *
 * Stands down while a prompt's turn loads (`hold`) and while its workspace is
 * hidden — a fill in flight stops at its next page then. A gap that failed is
 * skipped until `retry`; the others go on.
 */
export function useHistoryGapFiller(options: GapFillerOptions) {
  const { transcript, conversationKey, historyGaps } = options;
  const activity = useWorkspaceActivity();
  const work = useFillerState(options);
  const [fillingGapId, setFillingGapId] = useState<string | null>(null);
  // A copy of `work.failed`, so the rows re-render when it changes.
  const [failures, setFailures] = useState<ReadonlyMap<string, string>>(() => new Map());
  const publishFailures = useCallback((): void => setFailures(new Map(work.failed)), [work]);

  const shouldContinue = useCallback(
    (generation: number): boolean =>
      generation === work.generation && work.paused === 0 && activity.isActive(),
    [activity, work],
  );

  const fill = useCallback(
    (target: Target, run: FillHistoryGap, schedule: () => void): void => {
      const generation = work.generation;
      const gapsBefore = work.gaps;
      work.filling = target.gapId;
      setFillingGapId(target.gapId);
      const settle = (message: string | null): void => {
        if (generation !== work.generation) return;
        work.filling = null;
        setFillingGapId(null);
        if (message !== null) {
          work.failed.set(target.gapId, message);
          publishFailures();
        }
        // Go on only once the fill moved a gap: one that changed nothing would
        // be picked again at once. Gaps not re-rendered yet wake the filler
        // from the effect below when they are.
        if (message !== null || work.gaps !== gapsBefore) schedule();
      };
      run(target.gapId, target.direction, () => shouldContinue(generation)).then(
        () => settle(null),
        (error: unknown) =>
          settle(
            apiErrorMessage(
              error,
              translateUi(
                "conversation.stream.useHistoryGapFiller.theServiceDidnTReturnTheseMessages",
                "The service didn't return these messages.",
              ),
            ),
          ),
      );
    },
    [publishFailures, work, shouldContinue],
  );

  const schedule = useCallback((): void => {
    if (work.frame || work.rows.size === 0) return;
    work.frame = requestAnimationFrame(() => {
      work.frame = 0;
      const run = work.onFillGap;
      if (!run || work.filling !== null) return;
      if (work.paused || !activity.isActive()) return;
      const target = pickTarget(transcript, work.rows, {
        failed: work.failed,
        prefetch: work.engaged,
      });
      if (target) fill(target, run, schedule);
    });
  }, [activity, fill, transcript, work]);

  const controls = useFillerControls(work, schedule, publishFailures);
  useFillerLifecycle({
    work,
    conversationKey,
    historyGaps,
    activity,
    schedule,
    setFillingGapId,
    publishFailures,
  });

  const status = useMemo<HistoryGapStatus>(
    () => ({ fillingGapId, failures, retry: controls.retry, trackRow: controls.trackRow }),
    [controls.retry, controls.trackRow, failures, fillingGapId],
  );
  return useMemo(
    () => ({
      status,
      /** Holds the filler while a prompt's turn loads; returns the release. */
      hold: controls.hold,
      /** The view moved: a gap may have come near it. */
      onScroll: controls.onScroll,
    }),
    [controls.hold, controls.onScroll, status],
  );
}

/** What the gap rows, a loading turn and the transcript's scroll call. */
function useFillerControls(work: FillerState, schedule: () => void, publishFailures: () => void) {
  const retry = useCallback((): void => {
    work.failed.clear();
    publishFailures();
    schedule();
  }, [work, schedule, publishFailures]);
  const trackRow = useCallback(
    (row: HTMLElement): (() => void) => {
      work.rows.add(row);
      schedule();
      return () => {
        work.rows.delete(row);
      };
    },
    [work, schedule],
  );
  // A prompt's turn loading splits the gap it is in: no page may move that gap
  // meanwhile. A newer hold outlives an older one's release.
  const hold = useCallback((): (() => void) => {
    work.holdCount += 1;
    const token = work.holdCount;
    work.paused = token;
    work.engaged = true;
    return () => {
      if (work.paused !== token) return;
      work.paused = 0;
      schedule();
    };
  }, [work, schedule]);
  const onScroll = useCallback((): void => {
    work.engaged = true;
    schedule();
  }, [work, schedule]);
  return useMemo(() => ({ retry, trackRow, hold, onScroll }), [hold, onScroll, retry, trackRow]);
}

interface LifecycleArgs {
  work: FillerState;
  conversationKey: string | null;
  historyGaps: readonly HistoryGap[];
  activity: ReturnType<typeof useWorkspaceActivity>;
  schedule: () => void;
  setFillingGapId: (gapId: string | null) => void;
  publishFailures: () => void;
}

function useFillerLifecycle({
  work,
  conversationKey,
  historyGaps,
  activity,
  schedule,
  setFillingGapId,
  publishFailures,
}: LifecycleArgs): void {
  // Another conversation in the same scroller: a fill still in flight belongs
  // to the old one and must not clear the new one's state when it lands.
  useLayoutEffect(() => {
    work.generation += 1;
    work.filling = null;
    work.failed.clear();
    work.paused = 0;
    work.engaged = false;
    setFillingGapId(null);
    publishFailures();
  }, [conversationKey, work, publishFailures, setFillingGapId]);
  useEffect(() => {
    // A failed gap another load closed takes its failure with it.
    const open = new Set(historyGaps.map((gap) => gap.id));
    const before = work.failed.size;
    for (const gapId of work.failed.keys()) if (!open.has(gapId)) work.failed.delete(gapId);
    if (work.failed.size !== before) publishFailures();
    if (historyGaps.length > 0) schedule();
  }, [historyGaps, work, schedule, publishFailures]);
  useEffect(() => activity.subscribe(schedule), [activity, schedule]);
  useEffect(
    () => () => {
      // A fill in flight belongs to this mount: its next page must not land.
      work.generation += 1;
      cancelAnimationFrame(work.frame);
      work.frame = 0;
    },
    [work],
  );
}

export type HistoryGapFiller = ReturnType<typeof useHistoryGapFiller>;
