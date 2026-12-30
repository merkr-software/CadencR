import { useLayoutEffect, type RefObject } from "react";

/**
 * Words that may fade at once each on a layer of its own. An ordinary stream
 * brings under ten per update; a burst being paced, or a block mounted with all
 * its text, brings hundreds, where so many layers cost more than repainting.
 */
const MAX_LAYERED_WORDS = 16;

/** A line is drawn through or under the words of these: it shows at once, the words fade. */
const LINED = "a, u, ins, del, s, strike, abbr";

/** Streamdown also marks what is not a word: a task's checkbox. */
const WORD = "span[data-sd-animate]";

function layerWords(added: Iterable<Node>): void {
  const words: Element[] = [];
  for (const node of added) {
    if (!(node instanceof Element)) continue;
    if (node.matches(WORD)) words.push(node);
    else words.push(...node.querySelectorAll(WORD));
  }
  if (words.length > MAX_LAYERED_WORDS) return;
  for (const word of words) {
    if (!word.closest(LINED)) word.setAttribute("data-reveal-layer", "");
  }
}

/**
 * Picks how each word of a `live` block fades in (`stream-reveal.css`): through
 * its opacity (`data-reveal-layer`) or, by default, its text color. Decided once,
 * as the word enters the document and before it is painted: changing it later
 * would play its fade again.
 */
export function useStreamReveal(root: RefObject<HTMLElement | null>, live: boolean): void {
  useLayoutEffect(() => {
    const { current } = root;
    if (!live || !current) return undefined;
    layerWords([current]);
    // Not from an effect of each render: Streamdown commits words on its own too.
    const observer = new MutationObserver((records) => {
      layerWords(records.flatMap((record) => [...record.addedNodes]));
    });
    observer.observe(current, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [root, live]);
}
