const listeners = new Map<Element, () => void>();

/**
 * Calls `callback` when the tab `element` is in was just put in a pane, its
 * first one included, before that is painted: it now has a size, and its
 * scrollers lost their offset. Returns the removal.
 */
export function whenTabMoved(element: Element, callback: () => void): () => void {
  listeners.set(element, callback);
  return () => {
    listeners.delete(element);
  };
}

/** `mount`, the element a tab is drawn in, was moved in the document. */
export function announceTabMove(mount: Element): void {
  for (const [element, callback] of listeners) {
    if (mount.contains(element)) callback();
  }
}
