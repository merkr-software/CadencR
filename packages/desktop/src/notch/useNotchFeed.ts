import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import {
  DEFAULT_NOTCH_PREFS,
  isNotchPreview,
  type NotchGeometry,
  type NotchPrefs,
  type NotchNotification,
  type NotchSnapshot,
} from "@/shared/notch";
import { answeredFeatureIds, withoutAnsweredPeeks, withoutOvertakenPeeks } from "./notch-answered";
import { notchBridge } from "./notch-bridge";
import { changeUiLanguage } from "@/shared/ui-i18n";

const MAX_QUEUED_PEEKS = 4;
/** Hover must settle this long before the island opens — passing through the menu bar shouldn't. */
const HOVER_INTENT_MS = 70;
/** Leaving briefly (a diagonal toward a row) must not slam the panel shut. */
const HOVER_GRACE_MS = 280;
/** A snooze ends on the wall clock, checked this often (timers stall while the Mac sleeps). */
const SNOOZE_CHECK_MS = 30_000;

export interface NotchFeed {
  snapshot: NotchSnapshot;
  geometry: NotchGeometry | null;
  prefs: NotchPrefs;
  /** False while nobody can see the island: loops and peek countdowns wait. */
  visible: boolean;
  /** Pointer over the island, debounced: intent on the way in, grace on the way out. */
  engaged: boolean;
  peek: NotchNotification | null;
  dropPeek: (id: string) => void;
  /** Done with a peek: drop it and close the island under the pointer. */
  closePeek: (id: string) => void;
  /** Agents that stopped waiting on the user in the latest snapshot; their peeks just left. */
  answered: ReadonlySet<number>;
  /** Epoch ms the island stays muted until; `null` once it is back. */
  snoozedUntil: number | null;
  /** Main closed the island under the pointer: drop it now rather than after the leave grace. */
  settle: () => void;
  /** Close the island under the pointer (main lets go of it until the pointer leaves). */
  release: () => void;
  error: string | null;
  reportError: (error: unknown) => void;
}

function useSnoozeDeadline() {
  const [until, setUntil] = useState<number | null>(null);
  useEffect(() => {
    if (until == null) return;
    const timer = setInterval(() => {
      if (Date.now() >= until) setUntil(null);
    }, SNOOZE_CHECK_MS);
    return () => clearInterval(timer);
  }, [until]);
  return [until, setUntil] as const;
}

const NONE_ANSWERED: ReadonlySet<number> = new Set();

/**
 * Applies each snapshot and, in the same render, retracts the permission and
 * question peeks whose agent stopped waiting: the user answered them in the app.
 *
 * `catchUp`, for a user who is back, drops the news overtaken meanwhile. Only
 * then: someone looking sees "done" even when a queued prompt follows at once.
 */
function snapshotApplier(
  setSnapshot: Dispatch<SetStateAction<NotchSnapshot>>,
  setQueue: Dispatch<SetStateAction<NotchNotification[]>>,
  setAnswered: Dispatch<SetStateAction<ReadonlySet<number>>>,
): { applySnapshot: (next: NotchSnapshot) => void; catchUp: () => void } {
  let latest: NotchSnapshot = { agents: [] };
  return {
    applySnapshot: (next) => {
      const answered = answeredFeatureIds(latest, next);
      latest = next;
      setSnapshot(next);
      setAnswered(answered.size > 0 ? answered : NONE_ANSWERED);
      if (answered.size > 0) setQueue((queue) => withoutAnsweredPeeks(queue, answered));
    },
    catchUp: () => {
      const now = latest;
      setQueue((queue) => withoutOvertakenPeeks(queue, now));
    },
  };
}

/** Ways to let go of a peek or of the whole island, stable across renders. */
function useLetGo(
  setQueue: Dispatch<SetStateAction<NotchNotification[]>>,
  setEngaged: Dispatch<SetStateAction<boolean>>,
  reportError: (error: unknown) => void,
) {
  const dropPeek = useCallback(
    (id: string) => setQueue((current) => current.filter((queued) => queued.id !== id)),
    [setQueue],
  );
  const settle = useCallback(() => setEngaged(false), [setEngaged]);
  const release = useCallback(() => {
    notchBridge().collapse().then(settle).catch(reportError);
  }, [reportError, settle]);
  const closePeek = useCallback(
    (id: string) => {
      dropPeek(id);
      release();
    },
    [dropPeek, release],
  );
  return { dropPeek, closePeek, settle, release };
}

export function useNotchFeed(): NotchFeed {
  const [snapshot, setSnapshot] = useState<NotchSnapshot>({ agents: [] });
  const [geometry, setGeometry] = useState<NotchGeometry | null>(null);
  const [prefs, setPrefs] = useState<NotchPrefs>(DEFAULT_NOTCH_PREFS);
  const [visible, setVisible] = useState(true);
  const [hovering, setHovering] = useState(false);
  const [engaged, setEngaged] = useState(false);
  const [queue, setQueue] = useState<NotchNotification[]>([]);
  const [snoozedUntil, setSnoozedUntil] = useSnoozeDeadline();
  const [answered, setAnswered] = useState<ReadonlySet<number>>(NONE_ANSWERED);
  const [error, setError] = useState<string | null>(null);

  const reportError = useCallback((cause: unknown) => {
    setError(cause instanceof Error ? cause.message : String(cause));
  }, []);
  const { dropPeek, closePeek, settle, release } = useLetGo(setQueue, setEngaged, reportError);

  useEffect(() => {
    const bridge = notchBridge();
    let active = true;
    let receivedLocale = false;
    const applyLocale = (locale: string) => {
      void changeUiLanguage(locale).catch((error: unknown) => {
        if (active) reportError(error);
      });
    };
    const { applySnapshot, catchUp } = snapshotApplier(setSnapshot, setQueue, setAnswered);
    const offs = [
      bridge.onSnapshot(applySnapshot),
      bridge.onGeometry(setGeometry),
      bridge.onPrefs(setPrefs),
      bridge.onLocale((locale) => {
        receivedLocale = true;
        applyLocale(locale);
      }),
      bridge.onHover(setHovering),
      bridge.onVisible((next) => {
        setVisible(next);
        if (next) catchUp();
      }),
      bridge.onSnooze((until) => {
        setSnoozedUntil(until);
        // Muted news is dropped, not deferred.
        if (until != null) setQueue((current) => current.filter(isNotchPreview));
      }),
      bridge.onNotification((notification) =>
        setQueue((current) =>
          [
            // A newer event for the same conversation replaces the older one.
            ...current.filter(
              (queued) =>
                notification.featureId == null || queued.featureId !== notification.featureId,
            ),
            notification,
          ].slice(-MAX_QUEUED_PEEKS),
        ),
      ),
    ];
    bridge
      .ready()
      .then((initial) => {
        if (!active) return;
        // A live change can arrive while the ready reply is still in flight.
        if (!receivedLocale) applyLocale(initial.locale);
        setGeometry(initial.geometry);
        applySnapshot(initial.snapshot);
        setPrefs(initial.prefs);
        setVisible(initial.visible);
        setSnoozedUntil(initial.snoozedUntil);
      })
      .catch((error: unknown) => {
        if (active) reportError(error);
      });
    return () => {
      active = false;
      offs.forEach((off) => off());
    };
  }, [reportError, setSnoozedUntil]);

  useEffect(() => {
    const timer = setTimeout(
      () => setEngaged(hovering),
      hovering ? HOVER_INTENT_MS : HOVER_GRACE_MS,
    );
    return () => clearTimeout(timer);
  }, [hovering]);

  // Errors are shown inside the open panel; clear them once it closes.
  useEffect(() => {
    if (!engaged) setError(null);
  }, [engaged]);

  return {
    snapshot,
    geometry,
    prefs,
    visible,
    engaged,
    peek: queue[0] ?? null,
    dropPeek,
    closePeek,
    answered,
    snoozedUntil,
    settle,
    release,
    error,
    reportError,
  };
}
