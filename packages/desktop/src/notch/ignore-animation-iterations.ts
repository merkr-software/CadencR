/**
 * Keeps React from listening to `animationiteration` on its root (it listens to every event
 * type, used or not). As soon as one listener exists, Chromium runs a main-thread frame on each
 * screen refresh from 40 ms before every turn of every CSS loop, to fire the event on time; with
 * the comet's twelve staggered dots that is half of all frames, for an event nobody handles.
 * Call it before `createRoot`; `onAnimationIteration` never fires under this root afterwards.
 */
export function ignoreAnimationIterations(root: HTMLElement): void {
  const listen: (...args: Parameters<HTMLElement["addEventListener"]>) => void =
    root.addEventListener.bind(root);
  root.addEventListener = (...args: Parameters<HTMLElement["addEventListener"]>): void => {
    if (args[0] !== "animationiteration") listen(...args);
  };
}
