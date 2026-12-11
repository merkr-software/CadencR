import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  useWorkspaceActivity,
  type WorkspaceActivity,
} from "@/components/workspace-pool/workspace-activity";
import { animationsDisabled } from "@/lib/animations/animations-disabled";
import {
  REVEAL_TICK_MS,
  isBurst,
  isFreshBlock,
  paceBurst,
  pacedRevealLength,
  type RevealPace,
} from "@/lib/stream-reveal-pace";

/** Max re-parse cadence for the actively streaming markdown block. */
const STREAMING_REPARSE_MS = 100;

/** Fresh blocks already mounted once, oldest first: a remount never replays their reveal. */
const mountedFreshBlocks = new Set<string>();
const MOUNTED_FRESH_BLOCKS_MAX = 256;

export interface StreamingMarkdown {
  /** The text to render: the content, or the part of it revealed so far. */
  text: string;
  /**
   * Render it as streaming: tokens still arrive, or a burst that came with the
   * last of them is still being revealed after the stream ended.
   */
  live: boolean;
}

/** The block a streaming text belongs to, so a burst it mounts with can be revealed. */
export interface RevealOrigin {
  blockId?: string;
  /** When the block started streaming. */
  startedAt?: string;
}

/** What a live block shows. */
interface RevealView {
  shown: string;
  /** The stream ended while a burst was being revealed: it is revealed to its end. */
  draining: boolean;
}

/** What the publish timer reads and writes between renders. */
interface RevealDriver extends RevealView {
  latest: string;
  /** Content at the last committed update, to size the next one. */
  committed: string;
  /** Whether a burst could be paced at that update. */
  pacingAllowed: boolean;
  /** The burst being revealed; null while text is shown as it comes. */
  pace: RevealPace | null;
  activity: WorkspaceActivity;
  publish: (view: RevealView) => void;
  timer: ReturnType<typeof setTimeout> | null;
  /** When the last publish finished rendering; null until the block mounted. */
  lastEmit: number | null;
  /** How long the last publish took, from its timer to the end of its render. */
  renderMs: number;
  /** Inside the timer's own synchronous render: its effects must not re-arm. */
  publishing: boolean;
  /** Between the mount effect and its cleanup: only then may the timer re-arm. */
  mounted: boolean;
}

interface InitialReveal {
  shown: string;
  pace: RevealPace | null;
  /** A block mounted within its fresh window, remembered once mounted. */
  freshBlockId?: string;
}

/**
 * What the actively streaming markdown block shows, and whether it renders as
 * streaming.
 *
 * Re-parse rate. The streaming block's content grows on every coalesced delta
 * batch, and the markdown block still being written is re-parsed in full each
 * time — O(length²) across a long stream. (Streamdown memoizes the *settled*
 * blocks above it, so this is bounded by the current block rather than the
 * whole message, but the quadratic is still there.) While `active`, the text
 * advances at most every ~100ms, so the parse cost is bounded by a time
 * cadence rather than the token rate.
 *
 * Bursts. A single update larger than ordinary token flow (see
 * `lib/stream-reveal-pace.ts`) is revealed at an even speed, at most every
 * `REVEAL_TICK_MS` and never sooner after a publish than it took to render,
 * and is all on screen about a second later, with whatever arrived
 * meanwhile. A block that
 * first mounts already holding such a burst, within `REVEAL_FRESH_BLOCK_MS`
 * of `origin.startedAt`, reveals it from the start; a remount shows it whole.
 * A burst still being revealed when the stream ends keeps going (`live`) until
 * it is all on screen. A hidden conversation or window and the motion
 * kill-switch show text as it comes. They are read at each update: the first
 * one after an update made under them is never taken for a burst, so text
 * that piled up while they held shows at once.
 *
 * When not streaming and nothing is left to reveal, the content passes
 * through immediately so the final message is never left truncated.
 *
 * Publishing is timer-only and flushed synchronously inside that timer task,
 * never from the effect: a setState scheduled from the effect of a sync
 * (WebSocket-driven) commit leaves a default-lane update pending at the tail
 * of that commit, and React's module-global nested-update counter throws error
 * #185 once ~50 consecutive sync commits end that way (see issue #211 and
 * 2bf1b003 for the previous instance). The flushed render commits before the
 * task ends, so this publish is never left pending for a later commit to
 * count. Being a sync commit, it also runs the markdown subtree's passive
 * effects in place: one of them setting state leaves a single default-lane
 * update behind, which the next clean commit resets — never one per frame.
 * It is not a transition either: every WebSocket flush commits on the
 * sync lane and restarts an interruptible render, so once the parse outlasts
 * a frame (slow CPU, long block) the transition never committed and the text
 * froze for seconds.
 */
export function useStreamingMarkdownReveal(
  content: string,
  active: boolean,
  origin?: RevealOrigin,
): StreamingMarkdown {
  const activity = useWorkspaceActivity();
  const [initial] = useState(() => initialReveal(content, active, origin, activity));
  const [view, setView] = useState<RevealView>({ shown: initial.shown, draining: false });
  const [prevActive, setPrevActive] = useState(active);
  const driverRef = useRef<RevealDriver | null>(null);
  driverRef.current ??= createDriver(content, initial, activity, setView);
  const driver = driverRef.current;
  driver.latest = content;
  driver.shown = view.shown;
  driver.draining = view.draining;
  driver.activity = activity;

  // Decide what the block shows when a stream starts or ends, once, in a
  // render-phase update: it re-renders before commit and leaves nothing
  // pending, unlike publishing from the effect.
  if (active !== prevActive) {
    setPrevActive(active);
    setView(active ? resume(driver, view, content) : settle(driver, view, content));
  }

  useEffect(() => {
    const current = driverRef.current;
    if (!current) return;
    // The mount is a publish: the first update waits out the window from it.
    current.lastEmit ??= Date.now();
    noteUpdate(current, content, active);
    // The timer re-arms itself after its own render, once `lastEmit` is set.
    if (current.publishing) return;
    if (!active && !view.draining) {
      disarm(current);
      return;
    }
    if (current.shown !== current.latest) arm(current);
  }, [content, active, view.draining]);

  // Cancel the pending publish on teardown and forget it. The fiber can
  // outlive its effects (StrictMode replays them on mount; a disconnected
  // subtree reconnects): the replayed effect above must then arm a fresh
  // timer, not trust the cancelled one, or the block stays frozen until the
  // turn ends.
  useEffect(() => {
    const current = driverRef.current;
    if (!current) return;
    current.mounted = true;
    if (initial.freshBlockId !== undefined) rememberMounted(initial.freshBlockId);
    return () => {
      current.mounted = false;
      disarm(current);
    };
  }, [initial]);

  const live = active || view.draining;
  const text = live ? view.shown : content;
  return useMemo(() => ({ text, live }), [text, live]);
}

/**
 * Bursts are paced only on screen and with motion on; elsewhere they show at
 * once. A hidden window counts as off screen: its timers are throttled to
 * about one a second, which would stretch a one-second reveal over many.
 */
function canPace(activity: WorkspaceActivity): boolean {
  return activity.isActive() && !document.hidden && !animationsDisabled();
}

/** A fresh block mounting with a burst starts on its first slice; any other mount shows it all. */
function initialReveal(
  content: string,
  active: boolean,
  origin: RevealOrigin | undefined,
  activity: WorkspaceActivity,
): InitialReveal {
  const now = Date.now();
  const freshBlockId = origin?.blockId;
  if (!active || freshBlockId === undefined || !isFreshBlock(origin?.startedAt, now)) {
    return { shown: content, pace: null };
  }
  if (mountedFreshBlocks.has(freshBlockId) || !isBurst("", content) || !canPace(activity)) {
    return { shown: content, pace: null, freshBlockId };
  }
  const pace = paceBurst(null, now);
  const length = pacedRevealLength(content, 0, now, pace);
  return { shown: content.slice(0, length), pace: { ...pace, from: now }, freshBlockId };
}

function createDriver(
  content: string,
  initial: InitialReveal,
  activity: WorkspaceActivity,
  publish: (view: RevealView) => void,
): RevealDriver {
  return {
    latest: content,
    shown: initial.shown,
    draining: false,
    committed: content,
    pacingAllowed: canPace(activity),
    pace: initial.pace && { ...initial.pace },
    activity,
    publish,
    timer: null,
    lastEmit: null,
    renderMs: 0,
    publishing: false,
    mounted: false,
  };
}

function rememberMounted(blockId: string): void {
  mountedFreshBlocks.delete(blockId);
  mountedFreshBlocks.add(blockId);
  if (mountedFreshBlocks.size <= MOUNTED_FRESH_BLOCKS_MAX) return;
  const oldest = mountedFreshBlocks.values().next();
  if (!oldest.done) mountedFreshBlocks.delete(oldest.value);
}

/**
 * Paces an update that is a burst still hidden, unless the previous one could
 * not be paced. (A stream resuming with a burst shows it whole.)
 */
function noteUpdate(driver: RevealDriver, content: string, active: boolean): void {
  const allowed = canPace(driver.activity);
  const hidden = driver.shown !== content;
  if (active && hidden && allowed && driver.pacingAllowed && isBurst(driver.committed, content)) {
    driver.pace = paceBurst(driver.pace, Date.now());
  }
  driver.committed = content;
  driver.pacingAllowed = allowed;
}

/**
 * The stream ended: a burst being revealed (or arriving with its end) is
 * revealed to its end; anything else shows whole from now on.
 */
function settle(driver: RevealDriver, view: RevealView, content: string): RevealView {
  const allowed = canPace(driver.activity);
  if (allowed && driver.pacingAllowed && isBurst(driver.committed, content)) {
    driver.pace = paceBurst(driver.pace, Date.now());
  }
  if (driver.pace && allowed && content !== view.shown && content.startsWith(view.shown)) {
    return { shown: view.shown, draining: true };
  }
  driver.pace = null;
  return { shown: content, draining: false };
}

/**
 * The stream (re)started: a burst still being revealed carries on; otherwise
 * start from the content, never from text left stale while inactive.
 */
function resume(driver: RevealDriver, view: RevealView, content: string): RevealView {
  if (view.draining && content.startsWith(view.shown))
    return { shown: view.shown, draining: false };
  driver.pace = null;
  return { shown: content, draining: false };
}

function nextShown(driver: RevealDriver, now: number): string {
  const { latest, shown, pace } = driver;
  if (pace === null || !latest.startsWith(shown) || !canPace(driver.activity)) {
    driver.pace = null;
    return latest;
  }
  const length = pacedRevealLength(latest, shown.length, now, pace);
  if (length >= latest.length) {
    driver.pace = null;
    return latest;
  }
  pace.from = now;
  return latest.slice(0, length);
}

function arm(driver: RevealDriver): void {
  if (driver.timer !== null) return;
  const paced = driver.pace !== null && canPace(driver.activity);
  // A reveal never re-parses for longer than it leaves the main thread idle.
  const cadence = paced ? Math.max(REVEAL_TICK_MS, driver.renderMs) : STREAMING_REPARSE_MS;
  const wait = Math.max(0, cadence - (Date.now() - (driver.lastEmit ?? 0)));
  driver.timer = setTimeout(() => tick(driver), wait);
}

function disarm(driver: RevealDriver): void {
  if (driver.timer !== null) clearTimeout(driver.timer);
  driver.timer = null;
}

function tick(driver: RevealDriver): void {
  driver.timer = null;
  const started = Date.now();
  const shown = nextShown(driver, started);
  const draining = driver.draining && shown !== driver.latest;
  if (shown !== driver.shown || draining !== driver.draining) {
    driver.shown = shown;
    driver.draining = draining;
    driver.publishing = true;
    try {
      flushSync(() => driver.publish({ shown, draining }));
    } finally {
      driver.publishing = false;
    }
  }
  // Stamped after the render: a parse that outlasts the window still leaves a
  // full window idle before the next one, so a slow machine never chains
  // uninterruptible parses back to back.
  driver.lastEmit = Date.now();
  driver.renderMs = driver.lastEmit - started;
  if (driver.mounted && driver.shown !== driver.latest) arm(driver);
}
