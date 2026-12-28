import { lazyChunk } from "./lazy-chunk";

/**
 * The "New guides" section, with the drawings of its guides, from its own
 * chunk: it only shows after an update. Render it under a `LazyBoundary`.
 */
export const LazyPostUpdateNewGuides = lazyChunk(() =>
  import("@/components/guides/PostUpdateNewGuides").then((module) => module.PostUpdateNewGuides),
);
