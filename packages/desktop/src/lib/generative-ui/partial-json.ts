/**
 * Parse the longest complete prefix of a JSON document that is still being
 * written: values that are not finished yet (a half-written number, a key
 * without its value) are dropped and the open containers are closed. Lets a
 * `cadencr-ui` spec render element by element while it streams.
 *
 * Returns `undefined` when no prefix holds a value yet.
 */
export function parsePartialJson(source: string): unknown {
  const safePoint = lastSafePoint(source);
  if (safePoint === null) return undefined;
  const closers = [...safePoint.stack]
    .reverse()
    .map((open) => (open === "{" ? "}" : "]"))
    .join("");
  try {
    return JSON.parse(source.slice(0, safePoint.index) + closers);
  } catch {
    return undefined;
  }
}

interface SafePoint {
  /** Cut the source here… */
  index: number;
  /** …and close these containers, innermost last. */
  stack: string;
}

interface ScanState {
  stack: string;
  /** Per open object: whether its current member is past its colon. */
  afterColon: boolean[];
  inString: boolean;
  escaped: boolean;
  safe: SafePoint | null;
}

function lastSafePoint(source: string): SafePoint | null {
  const state: ScanState = {
    stack: "",
    afterColon: [],
    inString: false,
    escaped: false,
    safe: null,
  };
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (state.inString) scanString(state, char, index);
    else if (!scanStructure(state, char, index)) return state.safe;
  }
  return state.safe;
}

function scanString(state: ScanState, char: string, index: number): void {
  if (state.escaped) {
    state.escaped = false;
  } else if (char === "\\") {
    state.escaped = true;
  } else if (char === '"') {
    state.inString = false;
    // A finished string is a whole value in an array or after a colon; as an
    // object key it still needs its value.
    const top = state.stack.at(-1);
    if (top === "[" || (top === "{" && state.afterColon.at(-1))) {
      state.safe = { index: index + 1, stack: state.stack };
    }
  }
}

/** Advances over one structural character; false on a malformed document. */
function scanStructure(state: ScanState, char: string, index: number): boolean {
  switch (char) {
    case '"':
      state.inString = true;
      return true;
    case "{":
    case "[":
      state.stack += char;
      if (char === "{") state.afterColon.push(false);
      state.safe = { index: index + 1, stack: state.stack };
      return true;
    case "}":
    case "]": {
      const open = state.stack.at(-1);
      if ((char === "}" && open !== "{") || (char === "]" && open !== "[")) return false;
      state.stack = state.stack.slice(0, -1);
      if (char === "}") state.afterColon.pop();
      state.safe = { index: index + 1, stack: state.stack };
      return true;
    }
    case ":":
      if (state.stack.at(-1) === "{") state.afterColon[state.afterColon.length - 1] = true;
      return true;
    case ",":
      // Everything before the comma is complete.
      state.safe = { index, stack: state.stack };
      if (state.stack.at(-1) === "{") state.afterColon[state.afterColon.length - 1] = false;
      return true;
    default:
      return true;
  }
}
