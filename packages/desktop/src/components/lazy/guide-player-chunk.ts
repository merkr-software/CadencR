import { lazyChunk } from "./lazy-chunk";

/**
 * The guide card, its illustrations and its positioning, from their own chunk:
 * most sessions never play a guide. Render it under a `LazyBoundary`.
 */
export const LazyGuidePlayer = lazyChunk(() =>
  import("@/components/guides/GuidePlayer").then((module) => module.GuidePlayer),
);
