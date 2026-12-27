import { useSyncExternalStore, type ComponentType } from "react";
import type { LucideIcon } from "lucide-react";

/** A calendar day of any year. `month` is 1 (January) to 12 (December). */
interface SeasonDay {
  month: number;
  day: number;
}

interface SeasonEventCopy {
  /** What the effect looks like, for the settings row and the command palette. */
  description: string;
  inviteTitle: string;
  inviteDescription: string;
  /** Search words for the settings and the palette (see `localizedSearchKeywords`). */
  keywords: string[];
}

export interface SeasonEvent {
  /** Stable name: it is stored with the invites already shown. */
  id: string;
  /** First and last day, both included, in local time. `end` may fall in the next year. */
  start: SeasonDay;
  end: SeasonDay;
  icon: LucideIcon;
  /**
   * The effect, laid over the whole window on every theme. It must not take
   * pointer events, and must stay still when `animated` is false (Fluid
   * animations off, or reduced motion).
   */
  Effects: ComponentType<{ animated: boolean }>;
  /** Keep the parameter named `t`, with literal keys and defaults: the catalog check reads them. */
  copy: (t: (key: string, defaultValue: string) => string) => SeasonEventCopy;
}

/**
 * The temporary effects of the year. To ship one, add an entry here and its copy
 * to every catalog in `lib/i18n/catalogs/`: during its dates season mode shows up in the app (settings row,
 * sidebar button, palette command, one-time invite) and draws its `Effects`
 * for whoever turned it on. Outside every event, season mode is hidden.
 * When two events overlap, the first one wins.
 */
const SEASON_EVENTS: readonly SeasonEvent[] = [];

const CALENDAR_CHECK_MS = 60_000;

const dayRank = ({ month, day }: SeasonDay): number => month * 100 + day;

/**
 * The occurrence of `event` that `now` falls in, named after the year it
 * starts in (January 3rd, 2027 belongs to "<id>-2026" when the event starts in
 * December), or null outside its dates.
 */
export function seasonOccurrence(
  event: Pick<SeasonEvent, "id" | "start" | "end">,
  now: Date,
): string | null {
  const today = dayRank({ month: now.getMonth() + 1, day: now.getDate() });
  const start = dayRank(event.start);
  const end = dayRank(event.end);
  const year = now.getFullYear();
  if (start <= end) return today >= start && today <= end ? `${event.id}-${year}` : null;
  if (today >= start) return `${event.id}-${year}`;
  return today <= end ? `${event.id}-${year - 1}` : null;
}

/** The event `now` falls in, or null when there is none. */
export function seasonEventAt(
  now: Date,
  events: readonly SeasonEvent[] = SEASON_EVENTS,
): SeasonEvent | null {
  return events.find((event) => seasonOccurrence(event, now) != null) ?? null;
}

function followCalendar(onChange: () => void): () => void {
  const timer = setInterval(onChange, CALENDAR_CHECK_MS);
  return () => clearInterval(timer);
}

const followNothing = (): (() => void) => () => {};

/** The current event. An app left open follows the calendar when one starts or ends. */
export function useSeasonEvent(events: readonly SeasonEvent[] = SEASON_EVENTS): SeasonEvent | null {
  return useSyncExternalStore(events.length > 0 ? followCalendar : followNothing, () =>
    seasonEventAt(new Date(), events),
  );
}
