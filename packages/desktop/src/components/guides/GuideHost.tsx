import type { ReactElement } from "react";
import { LazyGuidePlayer } from "@/components/lazy/guide-player-chunk";
import { LazyBoundary } from "@/components/lazy/LazyBoundary";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useGuideStore } from "@/stores/guide-store";
import { useAutoGuide } from "./useAutoGuide";

/**
 * Mounted once. A concept of the sidebar is nearly always on screen, so most
 * of the time this follows the preferences; the player loads with a guide.
 */
export function GuideHost(): ReactElement | null {
  const isMobile = useIsMobile();
  const playing = useGuideStore((state) => state.playing);
  const hasMoment = useGuideStore((state) => state.moments.length > 0);
  const { t } = useUiTranslation();
  if (isMobile) return null;
  return (
    <>
      {hasMoment && <AutoGuide />}
      {playing && (
        // Holds only the chunk's loading and failure states: the card is portaled.
        <div className="fixed right-4 bottom-4 z-[49] rounded-md border border-border bg-popover shadow-md empty:hidden">
          <LazyBoundary label={t("guides.card.label", "Guide")} variant="inline">
            <LazyGuidePlayer key={playing.run} playing={playing} />
          </LazyBoundary>
        </div>
      )}
    </>
  );
}

function AutoGuide(): null {
  useAutoGuide();
  return null;
}
