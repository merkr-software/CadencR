/**
 * Text measuring and wrapping for diagram labels. Layout needs every node's
 * size before anything is drawn, so text is measured off-screen with a canvas
 * in the document's font, then wrapped to a width and capped to a line count
 * (the last kept line ends with an ellipsis).
 */

export interface TextStyle {
  size: number;
  weight: number;
  family: string;
}

export type MeasureText = (text: string, style: TextStyle) => number;

const ELLIPSIS = "…";

/**
 * The longest text a card or chip measures: far more than its two or three
 * wrapped lines show, and a bound on the wrapping work an agent's spec causes.
 */
export const MAX_TEXT_LENGTH = 200;

/** `text` cut to `MAX_TEXT_LENGTH` (never inside a surrogate pair), ellipsized when cut. */
export function clampText(text: string): string {
  if (text.length <= MAX_TEXT_LENGTH) return text;
  const code = text.charCodeAt(MAX_TEXT_LENGTH - 1);
  const end = code >= 0xd800 && code <= 0xdbff ? MAX_TEXT_LENGTH - 1 : MAX_TEXT_LENGTH;
  return text.slice(0, end) + ELLIPSIS;
}

/** The widest of `texts` (0 for none), without spreading them into `Math.max`. */
export function widest(texts: Iterable<string>, measure: (text: string) => number): number {
  let width = 0;
  for (const text of texts) width = Math.max(width, measure(text));
  return width;
}

/** Canvas metrics in the real font; a width estimate where no canvas exists (tests). */
export function createTextMeasure(doc: Document): MeasureText {
  const context = doc.createElement("canvas").getContext("2d");
  const cache = new Map<string, number>();
  return (text, style) => {
    const font = `${style.weight} ${style.size}px ${style.family}`;
    const key = `${font}\n${text}`;
    let width = cache.get(key);
    if (width === undefined) {
      if (context) {
        context.font = font;
        width = context.measureText(text).width;
      } else {
        width = text.length * style.size * 0.56;
      }
      cache.set(key, width);
    }
    return width;
  };
}

/**
 * Where an identifier may break: after `_ / . - ·` and `:`, and between a
 * lowercase letter or digit and the uppercase letter after it (camelCase).
 */
const TOKEN_BREAK = /(?<=[_/.\-·:\\])(?=.)|(?<=[\p{Ll}\d])(?=\p{Lu})/u;

/** `word` cut character by character into pieces no wider than the line. */
function breakChars(word: string, fits: (text: string) => boolean): string[] {
  const pieces: string[] = [];
  let piece = "";
  for (const char of word) {
    if (piece !== "" && !fits(piece + char)) {
      pieces.push(piece);
      piece = char;
    } else {
      piece += char;
    }
  }
  if (piece !== "" || pieces.length === 0) pieces.push(piece);
  return pieces;
}

/**
 * `word` cut into pieces no wider than the line (paths, snake_case and
 * camelCase identifiers): at its natural break points first, by character
 * only for a segment that still does not fit.
 */
function breakWord(word: string, fits: (text: string) => boolean): string[] {
  const pieces: string[] = [];
  let piece = "";
  for (const segment of word.split(TOKEN_BREAK)) {
    if (piece !== "" && fits(piece + segment)) {
      piece += segment;
      continue;
    }
    if (piece !== "") pieces.push(piece);
    const parts = fits(segment) ? [segment] : breakChars(segment, fits);
    pieces.push(...parts.slice(0, -1));
    piece = parts[parts.length - 1] ?? "";
  }
  if (piece !== "" || pieces.length === 0) pieces.push(piece);
  return pieces;
}

function ellipsize(line: string, fits: (text: string) => boolean): string {
  let kept = line.trimEnd();
  while (kept !== "" && !fits(kept + ELLIPSIS)) kept = kept.slice(0, -1).trimEnd();
  return kept + ELLIPSIS;
}

/**
 * `text` wrapped greedily into lines no wider than `width`, at most
 * `maxLines` of them; when text remains, the last line is ellipsized.
 */
export function wrapText(
  text: string,
  width: number,
  maxLines: number,
  measure: (text: string) => number,
): string[] {
  const fits = (candidate: string) => measure(candidate) <= width;
  const words = text.split(/\s+/).filter((word) => word !== "");
  const lines: string[] = [];
  let current = "";
  let truncated = false;
  for (const word of words) {
    const candidate = current === "" ? word : `${current} ${word}`;
    if (fits(candidate)) {
      current = candidate;
      continue;
    }
    if (current !== "") lines.push(current);
    const pieces = fits(word) ? [word] : breakWord(word, fits);
    lines.push(...pieces.slice(0, -1));
    current = pieces[pieces.length - 1] ?? "";
    if (lines.length >= maxLines) {
      truncated = true;
      break;
    }
  }
  if (!truncated && current !== "") lines.push(current);
  if (lines.length > maxLines || truncated) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = ellipsize(kept[maxLines - 1] ?? "", fits);
    return kept;
  }
  return lines;
}
