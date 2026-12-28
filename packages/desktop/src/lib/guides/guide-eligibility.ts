import { compareVersions } from "@/lib/marketplace-versions";
import type { Guide, GuideId } from "./guide-types";

/** A newcomer's baseline: every concept is new to them. */
export const NEWCOMER_BASELINE = "0.0.0";

/** A newcomer, to whom everything is new, is shown at most one guide in this time. */
export const AUTO_GUIDE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Except for the novelty of an update where the user just went, a guide waits
 * this long after another one, played on demand included: closing a guide must
 * not bring the next.
 */
export const NEXT_GUIDE_INTERVAL_MS = 60 * 60 * 1000;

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
  /** See `LAST_AUTO_GUIDE_KEY`. */
  lastAutoAt: number | null;
  /** See `LAST_GUIDE_KEY`. */
  lastGuideAt: number | null;
  now: number;
}

/** Whether an update brought the concept to this user. */
export function isNovelty(guide: Pick<Guide, "introducedIn">, since: string | null): boolean {
  return since !== null && isIntroducedAfter(guide, since);
}

/** The sidebar shows on every page: its concepts are met without going anywhere. */
function isAmbient(guide: Pick<Guide, "place">): boolean {
  return guide.place === "sidebar";
}

/** A clock set back must not silence the guides until it catches up. */
function hasPassed(since: number | null, interval: number, now: number): boolean {
  return since === null || now < since || now - since >= interval;
}

/**
 * Whether a guide may open by itself where its concept is used. The novelties
 * of an update each open as the user goes to them; the others are spread.
 */
export function canOpenByItself(guide: Guide, context: AutoGuideContext): boolean {
  const { enabled, seen, baseline, lastAutoAt, lastGuideAt, now } = context;
  if (!enabled || baseline === null || seen.has(guide.id)) return false;
  if (!isIntroducedAfter(guide, baseline)) return false;
  const isNew = isNovelty(guide, context.noveltiesSince);
  if (isNew && !isAmbient(guide)) return true;
  if (!hasPassed(lastGuideAt, NEXT_GUIDE_INTERVAL_MS, now)) return false;
  if (isNew) return true;
  // A newcomer's first guide is about what they do, not about the sidebar beside it.
  if (isAmbient(guide) && lastAutoAt === null && seen.size === 0) return false;
  return hasPassed(lastAutoAt, AUTO_GUIDE_INTERVAL_MS, now);
}

/**
 * The guides of `moments` that may open by themselves, the first to open
 * first: where the user went comes before what is always on screen, then the
 * order of the catalog.
 */
export function guidesToOpen(
  guides: readonly Guide[],
  moments: readonly GuideId[],
  context: AutoGuideContext,
): Guide[] {
  const open = guides.filter(
    (guide) => moments.includes(guide.id) && canOpenByItself(guide, context),
  );
  return [...open.filter((guide) => !isAmbient(guide)), ...open.filter(isAmbient)];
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
