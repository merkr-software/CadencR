import { useState } from "react";
import { Outlet, useRouterState } from "@tanstack/react-router";
import { STAGE_FADE_IN } from "@/components/app-stage/stage-route";
import { cn } from "@/lib/utils";

/**
 * The marketplace page on screen, list or details, each mounted anew: a
 * listing keeps nothing of the one before it. The app's stage fades the
 * marketplace in as a whole, so only what follows the page it was entered on
 * fades in here (`RoutedStage`).
 */
export function MarketplaceStage(): React.JSX.Element {
  // The committed page, as in `RoutedStage`: the location moves before it.
  const pathname = useRouterState({ select: (state) => state.matches.at(-1)?.pathname });
  const [entry, setEntry] = useState({ pathname, left: false });
  if (!entry.left && pathname !== entry.pathname) setEntry({ ...entry, left: true });
  return (
    <div key={pathname} className={cn("h-full", entry.left && STAGE_FADE_IN)}>
      <Outlet />
    </div>
  );
}
