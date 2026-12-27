import type { TranscriptScroll } from "./transcript-scroll";

const attached = new WeakMap<Element, TranscriptScroll>();

/** Lets the content of `scroller` find its transcript; returns the removal. */
export function registerTranscript(scroller: HTMLElement, transcript: TranscriptScroll) {
  attached.set(scroller, transcript);
  return (): void => {
    attached.delete(scroller);
  };
}

/** The transcript `element` is drawn in, or null outside of one. */
export function transcriptScrollOf(element: Element): TranscriptScroll | null {
  const scroller = element.closest("[data-transcript-scroller]");
  return scroller ? (attached.get(scroller) ?? null) : null;
}
