import { useEffect, useState } from "react";
import type { NotchNotification } from "@/shared/notch";
import { isAnsweredPeek } from "./notch-answered";
import type { IslandMode } from "./notch-island-layout";
import type { NotchFeed } from "./useNotchFeed";

interface Hold {
  engaged: boolean;
  /** The peek the pointer landed on, until it leaves the island. */
  peek: NotchNotification | null;
  /** That peek left because the user answered it in the app: the island closes with it. */
  answered: boolean;
}

/**
 * Peek wins over the list unless the user was already browsing it; a peek the
 * pointer lands on is *held* (countdown paused, clickable) rather than swapped
 * for the list under the cursor. A held peek answered in the app takes the
 * island with it instead of revealing the list.
 */
export function useIslandMode(
  feed: NotchFeed,
  hasAmbient: boolean,
  statusHidden: boolean,
): { mode: IslandMode; held: boolean } {
  const { engaged, peek, prefs, snoozedUntil, release } = feed;
  // Only the moment of engagement decides between holding a peek and browsing,
  // and only the moment the held peek leaves decides whether the island goes
  // too. Decided while rendering, so the panel never flashes in for a frame.
  const [hold, setHold] = useState<Hold>({ engaged, peek: null, answered: false });
  let { peek: heldPeek, answered } = hold;
  if (hold.engaged !== engaged) {
    heldPeek = engaged ? peek : null;
    answered = false;
    setHold({ engaged, peek: heldPeek, answered });
  } else if (heldPeek && peek?.id !== heldPeek.id) {
    answered = isAnsweredPeek(heldPeek, feed.answered);
    heldPeek = null;
    setHold({ engaged, peek: null, answered });
  }
  useEffect(() => {
    if (answered) release();
  }, [answered, release]);

  const held = peek != null && heldPeek?.id === peek.id;
  if (peek && (statusHidden || !engaged || held || answered)) return { mode: "peek", held };
  if (statusHidden) return { mode: "idle", held: false };
  if (engaged && !answered) return { mode: "expanded", held: false };
  // Out while something needs a glance; "always on" off or a snooze tucks it away between peeks.
  const ambient = prefs.alwaysOn && hasAmbient && snoozedUntil == null;
  return { mode: ambient ? "compact" : "idle", held: false };
}
