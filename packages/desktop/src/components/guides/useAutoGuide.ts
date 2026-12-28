import { useEffect } from "react";
import { isModalOpen } from "@/components/ui/modal-shield";
import { findGuideAnchor } from "@/lib/guides/guide-anchor";
import { guideById } from "@/lib/guides/guide-catalog";
import { canOpenByItself, isNovelty } from "@/lib/guides/guide-eligibility";
import { noveltiesSince } from "@/lib/guides/guide-novelty";
import { useGuidePreferences } from "@/lib/guides/guide-settings";
import { readGuideStorage, writeGuideStorage } from "@/lib/guides/guide-storage";
import type { GuideId } from "@/lib/guides/guide-types";
import { hasOpenOverlay } from "@/lib/shortcuts/dom-targets";
import { useGuideStore } from "@/stores/guide-store";

export const LAST_AUTO_GUIDE_KEY = "cadencr.guides.lastAutoOpenedAt";
export const AUTO_GUIDE_SETTLE_MS = 800;
export const AUTO_GUIDE_RETRY_MS = 3000;
export const AUTO_GUIDE_QUIET_MS = 4000;

let lastKeyAt = Number.NEGATIVE_INFINITY;

function noteKey(): void {
  lastKeyAt = Date.now();
}

if (typeof window !== "undefined") {
  window.addEventListener("keydown", noteKey, { capture: true });
  import.meta.hot?.dispose(() => window.removeEventListener("keydown", noteKey, { capture: true }));
}

function readLastAutoAt(): number | null {
  const at = Number(readGuideStorage(LAST_AUTO_GUIDE_KEY) ?? Number.NaN);
  return Number.isFinite(at) ? at : null;
}

/** Nothing being typed, chosen or answered, and someone to see it. */
function isUserQuiet(): boolean {
  return (
    document.visibilityState === "visible" &&
    !isModalOpen() &&
    !hasOpenOverlay() &&
    Date.now() - lastKeyAt >= AUTO_GUIDE_QUIET_MS
  );
}

/** A concept can be on screen in a tab that is not: its guide would hang on nothing. */
function hasVisibleAnchor(id: GuideId): boolean {
  return guideById(id).steps.some(({ anchor }) => findGuideAnchor(anchor) !== null);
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
    const since = noveltiesSince(baseline);
    // The concept the user just reached first.
    const pick = (): GuideId | undefined => {
      // Closed ones too: saving that takes a while, and can fail.
      const { over } = useGuideStore.getState();
      const context = {
        enabled,
        seen: over.size > 0 ? new Set([...seen, ...over]) : seen,
        baseline,
        noveltiesSince: since,
        lastAutoAt: readLastAutoAt(),
        now: Date.now(),
      };
      return moments.findLast((id) => canOpenByItself(guideById(id), context));
    };
    if (!pick()) return undefined;
    let timer = window.setTimeout(attempt, AUTO_GUIDE_SETTLE_MS);
    function attempt(): void {
      const id = pick();
      if (!id) return;
      if (!isUserQuiet() || !hasVisibleAnchor(id)) {
        timer = window.setTimeout(attempt, AUTO_GUIDE_RETRY_MS);
        return;
      }
      if (!isNovelty(guideById(id), since))
        writeGuideStorage(LAST_AUTO_GUIDE_KEY, String(Date.now()));
      useGuideStore.getState().play(id, "auto");
    }
    return () => window.clearTimeout(timer);
  }, [baseline, enabled, isPlaying, isReady, moments, seen]);
}
