import { useEffect, useSyncExternalStore } from "react";
import type { highlightCode as HighlightCodeFn } from "./highlight-cache";

export type HighlightLoaderState =
  | { status: "idle"; highlightCode: null; error: null }
  | { status: "loading"; highlightCode: null; error: null }
  | { status: "ready"; highlightCode: typeof HighlightCodeFn; error: null }
  | { status: "error"; highlightCode: null; error: unknown };

type HighlightImporter = () => Promise<{ highlightCode: typeof HighlightCodeFn }>;

const defaultImport: HighlightImporter = () => import("./highlight-cache");
let importer: HighlightImporter = defaultImport;
let state: HighlightLoaderState = { status: "idle", highlightCode: null, error: null };
let pending: Promise<typeof HighlightCodeFn> | null = null;
const listeners = new Set<() => void>();

function setState(next: HighlightLoaderState): void {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getHighlightLoaderState(): HighlightLoaderState {
  return state;
}

/**
 * Loads `highlight-cache` (lowlight + highlight.js) on demand and caches it for
 * synchronous highlighting on every subsequent code block.
 */
export function loadHighlightCode(): Promise<typeof HighlightCodeFn> {
  if (state.status === "ready") return Promise.resolve(state.highlightCode);
  if (pending) return pending;
  setState({ status: "loading", highlightCode: null, error: null });
  const request = importer().then(
    (module) => {
      pending = null;
      setState({ status: "ready", highlightCode: module.highlightCode, error: null });
      return module.highlightCode;
    },
    (error: unknown) => {
      pending = null;
      setState({ status: "error", highlightCode: null, error });
      throw error;
    },
  );
  pending = request;
  return request;
}

/** Subscribes to the lazy syntax-highlighter chunk and starts loading it on mount. */
export function useHighlightLoader(): HighlightLoaderState {
  const snapshot = useSyncExternalStore(
    subscribe,
    getHighlightLoaderState,
    getHighlightLoaderState,
  );
  useEffect(() => {
    if (snapshot.status === "idle") {
      // Rejection is recorded in loader state and surfaced in `HighlightedCode`.
      void loadHighlightCode().catch(() => undefined);
    }
  }, [snapshot.status]);
  return snapshot;
}

/** Tests only: reset or override the dynamic chunk importer. */
export const __highlightLoaderTestHelpers = {
  reset(customImporter?: HighlightImporter): void {
    importer = customImporter ?? defaultImport;
    pending = null;
    setState({ status: "idle", highlightCode: null, error: null });
  },
};
