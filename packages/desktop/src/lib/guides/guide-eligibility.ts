import { compareVersions } from "@/lib/marketplace-versions";
import type { Guide } from "./guide-types";

/** A newcomer's baseline: every concept is new to them. */
export const NEWCOMER_BASELINE = "0.0.0";

/** A newcomer, to whom everything is new, is shown at most one guide in this time. */
export const AUTO_GUIDE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Whether the concept came after `version`. An unreadable version hides the guide. */
export function isIntroducedAfter(guide: Pick<Guide, "introducedIn">, version: string): boolean {
  return (compareVersions(guide.introducedIn, version) ?? 0) > 0;
}

export interface AutoGuideContext {
  enabled: boolean;
  seen: ReadonlySet<string>;
  /** The version this user started from; null until it is known. */
  baseline: string | null;
  /** See `noveltiesSince`. */
  noveltiesSince: string | null;
  /** When Cadencr last opened a newcomer's guide by itself, in ms since the epoch. */
  lastAutoAt: number | null;
  now: number;
}

/** Whether an update brought the concept to this user. */
export function isNovelty(guide: Pick<Guide, "introducedIn">, since: string | null): boolean {
  return since !== null && isIntroducedAfter(guide, since);
}

/**
 * Whether a guide may open by itself where its concept is used. The novelties
 * of an update each open as the user meets them; only a newcomer's are spread.
 */
export function canOpenByItself(guide: Guide, context: AutoGuideContext): boolean {
  const { enabled, seen, baseline, lastAutoAt, now } = context;
  if (!enabled || baseline === null || seen.has(guide.id)) return false;
  if (!isIntroducedAfter(guide, baseline)) return false;
  if (isNovelty(guide, context.noveltiesSince)) return true;
  // A clock set back must not silence the guides until it catches up.
  const elapsed = lastAutoAt === null ? Infinity : now - lastAutoAt;
  return elapsed < 0 || elapsed >= AUTO_GUIDE_INTERVAL_MS;
}

/** The guides to announce after an update: what the user did not have, and has not seen. */
export function guidesNewSince(
  guides: readonly Guide[],
  /** Null: no update can be told. */
  since: string | null,
  seen: ReadonlySet<string>,
): Guide[] {
  return guides.filter((guide) => isNovelty(guide, since) && !seen.has(guide.id));
}
