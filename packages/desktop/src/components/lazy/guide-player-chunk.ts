import { preloadableChunk } from "./lazy-chunk";

/**
 * The guide card, its illustrations and its positioning, from their own chunk:
 * most sessions never play a guide. Render `LazyGuidePlayer` under a
 * `LazyBoundary`, or load it with `preloadGuidePlayer` first when an automatic
 * guide should not show a load or failure state on its own.
 */
const guidePlayerChunk = preloadableChunk(() =>
  import("@/components/guides/GuidePlayer").then((module) => module.GuidePlayer),
);

export const LazyGuidePlayer = guidePlayerChunk.Component;
export const preloadGuidePlayer = guidePlayerChunk.preload;
