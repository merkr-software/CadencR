import { memo, useCallback, useState, type ReactElement, type ReactNode } from "react";
import { useRouterState } from "@tanstack/react-router";
import { RootErrorBoundary } from "@/components/RootErrorBoundary";
import { useIsMobile } from "@/hooks/useIsMobile";
import { cn } from "@/lib/utils";
import { ConversationLayer } from "./ConversationLayer";
import { StageLandingContext } from "./stage-landing";
import { isRestoreStep, routedContentKey, STAGE_FADE_IN, stageLayout } from "./stage-route";

/**
 * Whether what the stage shows now fades in. The page or conversation the app
 * opens on appears without a fade, whether it is already there when the window
 * shows (`electron/main/startup-reveal.ts`) or comes just after; the redirects
 * that restore it do not count, unless one shows a page of its own
 * (`useStageLanding`). Everything shown after leaving it fades in, that one
 * included.
 */
function useFadeIn(contentKey: string, phone: boolean): { fadeIn: boolean; land: () => void } {
  const [opening, setOpening] = useState<{ landing: string | null; left: boolean }>({
    landing: null,
    left: false,
  });
  const [restoreStepLanded, setRestoreStepLanded] = useState(false);
  const land = useCallback(() => setRestoreStepLanded(true), []);
  if (opening.landing === null && (restoreStepLanded || !isRestoreStep(contentKey, phone))) {
    setOpening({ landing: contentKey, left: false });
  } else if (opening.landing !== null && !opening.left && contentKey !== opening.landing) {
    setOpening({ ...opening, left: true });
  }
  return { fadeIn: opening.left, land };
}

/**
 * The app shell's main area: the routed page, and the conversation layer
 * (`ConversationLayer`) over it. Its tree never changes shape with the layout
 * or the panes, so a fold, a rotation or a window crossing the phone width
 * re-renders it in place: the workspace on screen stays mounted, scrolled
 * where it was, its dialogs open.
 *
 * On a conversation the routed page renders nothing and the layer shows the
 * conversation; on the phone inbox the layer stays mounted, every workspace
 * hidden, so going back is a flip.
 *
 * A leaf that selects its own key, so a conversation switch (same key)
 * renders nothing in the root chain above it.
 */
export const RoutedStage = memo(function RoutedStage({
  outlet,
}: {
  outlet: ReactNode;
}): ReactElement {
  // Keyed on the committed matches, not on `location`: the location moves when
  // a navigation starts and the matches (what the outlet and the conversation
  // layer render) when it commits, so a key read from the location remounted
  // the old page and showed the layer without a conversation for a frame.
  // No route matched: only the root match is left, whose pathname is "/" —
  // key the not-found page on its own location so it is never the home page.
  const contentKey = useRouterState({
    select: (state) => {
      const leaf = state.matches.at(-1);
      const unmatched = !leaf || leaf.routeId === "__root__";
      return routedContentKey(unmatched ? state.location.pathname : leaf.pathname);
    },
  });
  const phone = useIsMobile();
  const layout = stageLayout(contentKey, phone);
  const { fadeIn, land } = useFadeIn(contentKey, phone);
  return (
    <div className="relative h-full w-full">
      <RootErrorBoundary>
        <div key={contentKey} className={cn("h-full", fadeIn && STAGE_FADE_IN)}>
          <StageLandingContext.Provider value={land}>{outlet}</StageLandingContext.Provider>
        </div>
        {layout.keepConversations ? (
          <ConversationLayer shown={layout.conversationShown} fadeIn={fadeIn} />
        ) : null}
      </RootErrorBoundary>
    </div>
  );
});
