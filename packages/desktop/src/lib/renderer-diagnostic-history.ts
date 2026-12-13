import type { DiagnosticEvent } from "@/shared/renderer-diagnostics";

/** The export schema's breadcrumb cap, shared by both buffers. */
const MAX_BREADCRUMBS = 100;
/** Navigation, interaction, errors and other context: low rate, long memory. */
const CONTEXT_WINDOW_MS = 10 * 60_000;
const REPEAT_MS = 1_000;
/** Token-rate traffic gets its own smaller, shorter buffer so it cannot evict context. */
const HIGH_FREQUENCY_LIMIT = 20;
const HIGH_FREQUENCY_WINDOW_MS = 60_000;
/** A burst continues while repeats arrive within this gap... */
const BURST_GAP_MS = 2_000;
/** ...and is split at this span, so a long stream keeps a coarse timeline. */
const BURST_SPAN_MS = 10_000;
const HIGH_FREQUENCY_SESSION_ACTIONS: ReadonlySet<string> = new Set(["message", "usage_update"]);

type Kind = DiagnosticEvent["kind"];
type Detail = DiagnosticEvent["detail"];

function isHighFrequency(kind: Kind, detail: Detail): boolean {
  return (
    kind === "stream" &&
    detail.domain === "session" &&
    typeof detail.action === "string" &&
    HIGH_FREQUENCY_SESSION_ACTIONS.has(detail.action)
  );
}

function createBuffer(
  limit: number,
  windowMs: number,
  canExtend: (entry: DiagnosticEvent, time: number) => boolean,
) {
  const events: DiagnosticEvent[] = [];
  // Newest entry per detail, so interleaved streams keep aggregating.
  const buckets = new Map<string, DiagnosticEvent>();
  return {
    /** Interleaved entries merge per detail; the others only with the latest entry. */
    record(time: number, kind: Kind, detail: Detail, interleaved: boolean) {
      const key = JSON.stringify([kind, detail]);
      const last = events.at(-1);
      const candidate = interleaved
        ? buckets.get(key)
        : last && JSON.stringify([last.kind, last.detail]) === key
          ? last
          : undefined;
      if (candidate && canExtend(candidate, time)) {
        candidate.count += 1;
        candidate.lastAt = time;
        return;
      }
      const entry: DiagnosticEvent = { at: time, kind, detail: { ...detail }, count: 1 };
      events.push(entry);
      if (interleaved) {
        buckets.delete(key);
        buckets.set(key, entry);
        if (buckets.size > 32) buckets.delete(buckets.keys().next().value!);
      }
      if (events.length > limit) events.shift();
    },
    recent: (time: number) =>
      events.filter((event) => time - (event.lastAt ?? event.at) <= windowMs),
  };
}

/** Plain bounded memory: no React/Zustand writes, timers, or per-token storage. */
export function createDiagnosticHistory(now: () => number = Date.now) {
  const context = createBuffer(
    MAX_BREADCRUMBS,
    CONTEXT_WINDOW_MS,
    (entry, time) => time - entry.at < REPEAT_MS,
  );
  const highFrequency = createBuffer(
    HIGH_FREQUENCY_LIMIT,
    HIGH_FREQUENCY_WINDOW_MS,
    (entry, time) =>
      time - (entry.lastAt ?? entry.at) < BURST_GAP_MS && time - entry.at < BURST_SPAN_MS,
  );
  return {
    record(kind: Kind, detail: Detail) {
      const time = now();
      if (isHighFrequency(kind, detail)) highFrequency.record(time, kind, detail, true);
      else context.record(time, kind, detail, kind === "stream");
    },
    snapshot(): DiagnosticEvent[] {
      const time = now();
      const bursts = highFrequency.recent(time);
      return [...context.recent(time).slice(bursts.length - MAX_BREADCRUMBS), ...bursts]
        .sort((a, b) => a.at - b.at)
        .map((event) => ({ ...event, detail: { ...event.detail } }));
    },
  };
}
