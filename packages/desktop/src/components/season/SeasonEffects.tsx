import type { ReactElement } from "react";
import { useAnimationsEnabled } from "@/lib/animations/animations-setting";
import { useSeasonEvent, type SeasonEvent } from "@/lib/season/season-events";
import { useSeasonMode } from "@/lib/season/season-setting";

/**
 * Season overlay, mounted once from `RootOverlays`: draws the effect of the
 * current event (see `season-events.ts`), on every theme, when the
 * `season_mode` workspace setting is on. Nothing outside an event.
 */
export function SeasonEffects(): ReactElement | null {
  const event = useSeasonEvent();
  return event && <EventEffects event={event} />;
}

function EventEffects({ event }: { event: SeasonEvent }): ReactElement | null {
  const { enabled } = useSeasonMode();
  const { enabled: animated } = useAnimationsEnabled();
  return enabled ? <event.Effects animated={animated} /> : null;
}
