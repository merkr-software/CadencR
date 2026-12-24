/**
 * What an agent error says once Cadencr's and the transport's framing is taken
 * off: "Claude Code ended the turn with an error (success): You've hit your
 * 5-hour limit · resets 7pm [stop reason: stop_sequence]" says "You've hit your
 * 5-hour limit · resets 7pm". Read from the text alone, since a stored error
 * keeps no code. The raw text stays one click away (`ErrorBlock`).
 */

/** Taken off the end, in order: what the service appends after the message. */
const TRAILERS: readonly RegExp[] = [
  /\n\nDiagnostics saved to: [^\n]*$/,
  /\n\n\(Failed to save stream diagnostics to disk\.\)$/,
  / \[stop reason: [^\]\n]*\]$/,
  / Raw payload:\n[\s\S]*$/,
  /, url: https?:\/\/[^\n]*$/,
];

/** Taken off the start, in order: who reported the failure, and how. */
const PREFIXES: readonly RegExp[] = [
  /^[^:\n]{1,60}? ended the turn with an error(?: \([\w-]*\))?(?:: |\.$)/,
  /^(?:[\w/ -]{1,60} failed: )?[\w -]{1,60} returned error -?\d+: /,
  /^Internal error: /,
  /^unexpected status (?=\d{3}\b)/,
];

/**
 * Where a gateway's error page starts: only what precedes it reads as a message.
 * A quoted tag is a sentence about a page (`Unexpected token '<', "<html>…"`).
 */
const HTML_PAGE = /(?:^|[\s:])<(?:!doctype html|html)\b/i;

/** Where APIs put the sentence in a JSON error body, in order. */
const JSON_MESSAGE_KEYS = ["message", "detail", "error"] as const;

export function agentErrorMessage(content: string): string {
  let message = content.trim();
  for (const trailer of TRAILERS) message = message.replace(trailer, "").trimEnd();
  for (const prefix of PREFIXES) message = message.replace(prefix, "");
  message = withoutHtmlPage(withoutJsonBody(message));
  // An exit code is printed as Rust's `Option`, then the (often empty) stderr.
  return message
    .replace(/\bcode Some\((-?\d+)\)/, "code $1")
    .replace(/:\s*$/, "")
    .trim();
}

/** `Bad Request: {"detail":"The model is not supported."}` → `Bad Request: The model is not supported.` */
function withoutJsonBody(message: string): string {
  const start = message.indexOf("{");
  if (start === -1 || !message.endsWith("}")) return message;
  let body: unknown;
  try {
    body = JSON.parse(message.slice(start));
  } catch {
    return message; // Braces in a sentence, not a JSON body.
  }
  const sentence = jsonMessage(body);
  return sentence ? message.slice(0, start) + sentence : message;
}

function jsonMessage(body: unknown): string | undefined {
  if (typeof body === "string") return body.trim() || undefined;
  if (typeof body !== "object" || body === null) return undefined;
  const fields = new Map<string, unknown>(Object.entries(body));
  for (const key of JSON_MESSAGE_KEYS) {
    const sentence = jsonMessage(fields.get(key));
    if (sentence) return sentence;
  }
  return undefined;
}

function withoutHtmlPage(message: string): string {
  const start = message.search(HTML_PAGE);
  if (start === -1) return message;
  const before = message.slice(0, start).trimEnd().replace(/:$/, "");
  return before || (/<title>([^<]+)<\/title>/i.exec(message)?.[1]?.trim() ?? message);
}

/** Whether a message tells the user nothing: an internal state dump, a bare "Internal error". */
export function isOpaqueErrorMessage(message: string): boolean {
  if (/^internal error\.?$/i.test(message)) return true;
  const fields = message.replace(/^\[[\w-]+\]\s*/, "").split(/\s+/);
  return fields.every((field) => /^[\w-]+=/.test(field));
}
