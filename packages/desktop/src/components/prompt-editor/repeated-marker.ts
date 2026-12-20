import { readListMarker } from "./prompt-syntax";

const TYPED_MARKER = /^(?:[-*+]|(\d+)[.)])\s$/;
const TYPED_BOX = /^\[[ xX]\]\s$/;

interface SingleMarker {
  text: string;
  /** What may still be typed a second time: the box, once the marker was. */
  written: string | null;
}

/**
 * A new line in a list already holds its marker, and many type one by habit.
 * Returns the line with a single marker, the typed one, once `text` is the
 * marker `written` for it followed by another of the same family. `null` when
 * there is nothing to merge.
 */
export function withSingleMarker(text: string, written: string): SingleMarker | null {
  const item = readListMarker(written);
  if (item?.length !== written.length || !text.startsWith(written)) return null;
  const { indent, number, space, box } = item;
  const typed = text.slice(written.length);
  if (box && TYPED_BOX.test(typed)) {
    return { text: written.slice(0, -box.length) + typed, written: null };
  }
  const marker = TYPED_MARKER.exec(typed);
  if (!marker || (marker[1] === undefined) !== (number === undefined)) return null;
  const line = `${indent}${typed.trimEnd()}${space}${box}`;
  return { text: line, written: box ? line : null };
}
