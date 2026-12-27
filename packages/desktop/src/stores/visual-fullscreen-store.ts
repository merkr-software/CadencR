import { create } from "zustand";
import type { ConversationUiActions } from "@/components/generative-ui/ConversationUiActionsContext";
import { trackFeature } from "@/lib/feature-usage";

/**
 * The single full-screen drawing (a mermaid diagram, a `vega-lite` chart or a
 * `cadencr-html` visual), owned globally for the same reason as
 * `image-lightbox-store`: stream rows are virtualized, so a dialog portalled
 * from inside a message dies when that row scrolls away. Only
 * `VisualFullscreenHost` subscribes.
 */
export type FullscreenVisual =
  // Its SVG is already drawn; its ids must not collide with the inline copy's.
  | { kind: "mermaid"; code: string; svg: string }
  | { kind: "vega-lite"; code: string }
  // The host renders outside the conversation: visuals bring their
  // conversation's actions along.
  | { kind: "cadencr-html"; code: string; actions: ConversationUiActions | null };

interface VisualFullscreenState {
  visual: FullscreenVisual | null;
  close: () => void;
}

export const useVisualFullscreenStore = create<VisualFullscreenState>((set) => ({
  visual: null,
  close: () => set({ visual: null }),
}));

/** Open a visualization full screen from anywhere without subscribing to the store. */
export function openVisualFullscreen(visual: FullscreenVisual): void {
  trackFeature(visual.kind === "mermaid" ? "diagram_viewer" : "visual_viewer");
  useVisualFullscreenStore.setState({ visual });
}
