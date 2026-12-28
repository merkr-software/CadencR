import { useEffect } from "react";
import { isModalOpen } from "@/components/ui/modal-shield";
import { findGuideAnchor } from "@/lib/guides/guide-anchor";
import { GUIDES } from "@/lib/guides/guide-catalog";
import { guidesToOpen, isNovelty } from "@/lib/guides/guide-eligibility";
import { noveltiesSince } from "@/lib/guides/guide-novelty";
import { useGuidePreferences } from "@/lib/guides/guide-settings";
import {
  LAST_AUTO_GUIDE_KEY,
  LAST_GUIDE_KEY,
  noteGuideTime,
  readGuideTime,
} from "@/lib/guides/guide-storage";
import type { Guide } from "@/lib/guides/guide-types";
import { hasOpenOverlay } from "@/lib/shortcuts/dom-targets";
import { useGuideStore } from "@/stores/guide-store";

export const AUTO_GUIDE_SETTLE_MS = 800;
export const AUTO_GUIDE_RETRY_MS = 3000;
export const AUTO_GUIDE_QUIET_MS = 4000;

let lastKeyAt = Number.NEGATIVE_INFINITY;

function noteKey(): void {
  lastKeyAt = performance.now();
}

if (typeof window !== "undefined") {
  window.addEventListener("keydown", noteKey, { capture: true });
  import.meta.hot?.dispose(() => window.removeEventListener("keydown", noteKey, { capture: true }));
}

/** Nothing being typed, chosen or answered, and someone to see it. */
function isUserQuiet(): boolean {
  return (
    document.visibilityState === "visible" &&
    navigator.onLine !== false &&
    !isModalOpen() &&
    !hasOpenOverlay() &&
    performance.now() - lastKeyAt >= AUTO_GUIDE_QUIET_MS
  );
}

/** A concept can be on screen in a tab that is not: its guide would hang on nothing. */
function hasVisibleAnchor(guide: Guide): boolean {
  return guide.steps.some(({ anchor }) => findGuideAnchor(anchor) !== null);
}

/**
 * Opens the guide of a concept the user meets, once they are quiet. No timer
 * runs unless a guide is waiting for that.
 */
export function useAutoGuide(): void {
  const moments = useGuideStore((state) => state.moments);
  const isPlaying = useGuideStore((state) => state.playing !== null);
  const { enabled, seen, baseline, isReady } = useGuidePreferences();

  useEffect(() => {
    if (!isReady || isPlaying) return undefined;
    const candidates = (): Guide[] => {
      // Closed ones too: saving that takes a while, and can fail.
      const { over } = useGuideStore.getState();
      return guidesToOpen(GUIDES, moments, {
        enabled,
        seen: over.size > 0 ? new Set([...seen, ...over]) : seen,
        baseline,
        noveltiesSince: noveltiesSince(baseline),
        lastAutoAt: readGuideTime(LAST_AUTO_GUIDE_KEY),
        lastGuideAt: readGuideTime(LAST_GUIDE_KEY),
        now: Date.now(),
      });
    };
    if (candidates().length === 0) return undefined;
    let timer = window.setTimeout(attempt, AUTO_GUIDE_SETTLE_MS);
    function attempt(): void {
      const waiting = candidates();
      if (waiting.length === 0) return;
      const guide = isUserQuiet() ? waiting.find(hasVisibleAnchor) : undefined;
      if (!guide) {
        timer = window.setTimeout(attempt, AUTO_GUIDE_RETRY_MS);
        return;
      }
      // A novelty takes nothing from what a newcomer is still to be shown.
      if (!isNovelty(guide, noveltiesSince(baseline))) noteGuideTime(LAST_AUTO_GUIDE_KEY);
      useGuideStore.getState().play(guide.id, "auto");
    }
    return () => window.clearTimeout(timer);
  }, [baseline, enabled, isPlaying, isReady, moments, seen]);
}
