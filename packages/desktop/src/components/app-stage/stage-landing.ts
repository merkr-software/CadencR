import { createContext, useContext, useEffect } from "react";

/** Provided by `RoutedStage`: the page on a restore step is where the app opened. */
export const StageLandingContext = createContext<(() => void) | null>(null);

/**
 * For a page on a restore step (`isRestoreStep`: the desktop home) that shows
 * a page of its own instead of redirecting (no project, no feature, a load
 * error): the app opened on it, so whatever is shown next fades in.
 */
export function useStageLanding(landed: boolean): void {
  const land = useContext(StageLandingContext);
  useEffect(() => {
    if (landed) land?.();
  }, [land, landed]);
}
