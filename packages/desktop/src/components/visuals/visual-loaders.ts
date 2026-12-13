import { lazy } from "react";

/** `load`, started at most once: its promise is shared by every caller. */
export function once<T>(load: () => Promise<T>): () => Promise<T> {
  let started: Promise<T> | null = null;
  return () => (started ??= load());
}

/**
 * The `cadencr-html` renderer: a reply's fence and a visual artifact's card
 * share this one loader, so either one fetching it readies both.
 */
export const loadHtmlVisual = once(() => import("@/components/visuals/HtmlVisual"));
export const HtmlVisual = lazy(loadHtmlVisual);
