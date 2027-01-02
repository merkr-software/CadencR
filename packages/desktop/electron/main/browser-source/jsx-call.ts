/**
 * Finds a JSX call in a script of the page. The text is the page's: every
 * search here is linear, or stops after a fixed amount of work.
 */

const MAX_STEPS = 5_000_000;
const MAX_REGEXP_LENGTH = 1000;
/** A `/` after one of these opens a regular expression, not a division. */
const BEFORE_REGEXP = "(,=:[!&|?{};";

/** End of the string or template literal opened at `at`, or -1. */
function skipQuoted(code: string, at: number): number {
  const quote = code[at];
  for (let i = at + 1; i < code.length; i++) {
    if (code[i] === "\\") i++;
    else if (code[i] === quote) return i + 1;
    else if (quote === "`" && code.startsWith("${", i)) {
      i = skipBalanced(code, i + 1) - 1;
      if (i < 0) return -1;
    }
  }
  return -1;
}

/** End of the regular expression opened at `at`; `at + 1` when it is none. */
function skipRegExp(code: string, at: number): number {
  let inClass = false;
  const limit = Math.min(code.length, at + MAX_REGEXP_LENGTH);
  for (let i = at + 1; i < limit && code[i] !== "\n"; i++) {
    if (code[i] === "\\") i++;
    else if (code[i] === "[") inClass = true;
    else if (code[i] === "]") inClass = false;
    else if (code[i] === "/" && !inClass) return i + 1;
  }
  return at + 1;
}

/** End of the comment, regular expression or division at `at`, or -1. */
function skipSlash(code: string, at: number, last: string): number {
  if (code[at + 1] === "/" || code[at + 1] === "*") {
    const close = code[at + 1] === "/" ? "\n" : "*/";
    const end = code.indexOf(close, at + 2);
    return end < 0 ? -1 : end + close.length;
  }
  return BEFORE_REGEXP.includes(last) ? skipRegExp(code, at) : at + 1;
}

/** End of the bracketed expression opened at `at`, or -1 when it never closes. */
function skipBalanced(code: string, at: number): number {
  let depth = 0;
  let last = "";
  for (let i = at; i >= 0 && i < code.length;) {
    const char = code[i];
    if (char === '"' || char === "'" || char === "`") {
      i = skipQuoted(code, i);
      last = char;
    } else if (char === "/") {
      i = skipSlash(code, i, last);
    } else {
      if (char === "(" || char === "[" || char === "{") depth++;
      if ((char === ")" || char === "]" || char === "}") && --depth === 0) return i + 1;
      if (char.trim()) last = char;
      i++;
    }
  }
  return -1;
}

/** Offset of the JSX call that carries this line and column, if only one does. */
export function findJsxCall(script: string, line: number, column: number): number | null {
  const tail = new RegExp(
    `lineNumber:\\s{0,9}${line},\\s{0,99}columnNumber:\\s{0,9}${column},?\\s{0,99}\\}` +
      `\\s{0,99}(?:,\\s{0,99}[\\w$]{1,99})?\\s{0,99}\\)`,
    "g",
  );
  const tails = [...script.matchAll(tail)];
  if (tails.length !== 1) return null;
  const code = script.slice(0, tails[0].index + tails[0][0].length);
  const end = code.length;

  // From the nearest call before it outwards: the one that ends there is it.
  const opening = /DEV\d{0,9}\)?\(/y;
  let steps = 0;
  for (let at = code.lastIndexOf("DEV", end); at > 0; at = code.lastIndexOf("DEV", at - 1)) {
    const name = /\b_?jsxs?$/.exec(code.slice(Math.max(0, at - 6), at))?.[0];
    opening.lastIndex = at;
    if (!name || !opening.test(code)) continue;
    const open = opening.lastIndex - 1;
    const close = skipBalanced(code, open);
    if (close === end) return at - name.length;
    steps += (close < 0 ? end : close) - open;
    if (steps > MAX_STEPS) return null;
  }
  return null;
}
