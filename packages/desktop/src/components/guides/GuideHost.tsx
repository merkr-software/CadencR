import { useEffect, useState, type ComponentType, type ReactElement } from "react";
import { LazyGuidePlayer, preloadGuidePlayer } from "@/components/lazy/guide-player-chunk";
import { LazyBoundary } from "@/components/lazy/LazyBoundary";
import { isChunkLoadFailure } from "@/components/lazy/lazy-chunk";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useGuideStore, type PlayingGuide } from "@/stores/guide-store";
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
      {playing &&
        (playing.origin === "user" ? (
          <LazyBoundary
            label={t("guides.card.label", "Guide")}
            variant="overlay"
            onDismiss={() => useGuideStore.getState().close()}
          >
            <LazyGuidePlayer key={playing.run} playing={playing} />
          </LazyBoundary>
        ) : (
          <AutoGuidePlayer playing={playing} />
        ))}
    </>
  );
}

/**
 * Loads the player chunk quietly for an automatic guide. Nobody asked for it,
 * so a transient offline or stale-chunk fetch failure closes it silently rather
 * than blocking the workspace with a reload banner, and leaves the chunk
 * unpoisoned for later attempts.
 */
function AutoGuidePlayer({ playing }: { playing: PlayingGuide }): ReactElement | null {
  const [Player, setPlayer] = useState<ComponentType<{ playing: PlayingGuide }> | null>(null);
  const [fatalError, setFatalError] = useState<{ error: unknown } | null>(null);
  useEffect(() => {
    let active = true;
    preloadGuidePlayer().then(
      (Component) => {
        if (active) setPlayer(() => Component);
      },
      (error: unknown) => {
        if (!active) return;
        if (isChunkLoadFailure(error)) {
          console.warn("[guides] skipped automatic guide after chunk load failure", error);
          const current = useGuideStore.getState().playing;
          if (current?.origin === "auto") {
            useGuideStore.getState().markOver(current.id);
            useGuideStore.getState().close();
          }
          return;
        }
        setFatalError({ error });
      },
    );
    return () => {
      active = false;
    };
  }, []);
  if (fatalError) throw fatalError.error;
  return Player ? <Player key={playing.run} playing={playing} /> : null;
}

function AutoGuide(): null {
  useAutoGuide();
  return null;
}
