import { LruCache } from "@/lib/lru-cache";

interface RememberedVisual {
  height: number;
  /** The user asked to see the whole of a visual clipped at the inline cap. */
  expanded: boolean;
}

/**
 * Last rendered height per visual source, and whether the user expanded it. A
 * virtualized transcript remounts a visual every time it scrolls back into
 * view, and a theme switch remounts it too; starting at the remembered height,
 * expanded or not, keeps the list from jumping while the visual renders again.
 */
const visuals = new LruCache<RememberedVisual>(200);

export function rememberedHeight(source: string): number | undefined {
  return visuals.get(source)?.height;
}

export function rememberHeight(source: string, height: number): void {
  visuals.set(source, { height, expanded: visuals.get(source)?.expanded ?? false });
}

export function rememberedExpanded(source: string): boolean {
  return visuals.get(source)?.expanded ?? false;
}

/** Marks `source` expanded, at the full `height` it now shows. */
export function rememberExpanded(source: string, height: number): void {
  visuals.set(source, { height, expanded: true });
}
