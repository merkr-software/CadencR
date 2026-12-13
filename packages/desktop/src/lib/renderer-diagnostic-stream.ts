import type { DiagnosticEvent } from "@/shared/renderer-diagnostics";
import { parseErrorPayload } from "@/stores/ws-envelope-payload-session";
import type { WsEnvelope } from "./ws-envelope-contract";

/** `error`, `status_error`, `worktree.setup_error`, `turn_errored`... */
const ERROR_ACTION = /error(?:ed)?$/;
/** Service error codes are SCREAMING_SNAKE identifiers; anything else is not a code. */
const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const MESSAGE_LIMIT = 120;
/** Bounds the work on a pathological payload; only the first words survive anyway. */
const SCAN_LIMIT = 2_000;

/**
 * Quoted spans usually echo a value (serde, git, CLI arguments): never kept.
 * Each body stops at its next opener too, so an unmatched run stays linear.
 */
const QUOTED =
  /"[^"]*"|`[^`]*`|“[^“”]*”|‘[^‘’]*’|«[^«»]*»|„[^„“”]*[“”]|「[^「」]*」|(?<![\p{L}\p{N}])'[^']*'(?![\p{L}\p{N}])/gu;
const UNCLOSED_QUOTE = /(?:["`“”‘«„「]|(?<![\p{L}\p{N}])')[\s\S]*$/u;
/** A provider error type (`"type":"overloaded_error"`) is vocabulary, not a value. */
const ERROR_TYPE = /"type":\s*"([a-z]{1,24}(?:_[a-z]{1,24}){0,3}_error)"/g;
/** Allowlist: prose words, identifiers in one case style, numbers and our placeholders. */
const KEPT = new RegExp(
  `^(?:${[
    "[a-z]{1,24}",
    "(?:[A-Z][a-z]{1,23}){1,4}",
    "[a-z]{1,24}(?:[A-Z][a-z]{1,23}){1,3}",
    "[A-Z]{1,16}(?:_[A-Z]{1,16}){0,4}",
    "[a-z]{1,24}(?:_[a-z]{1,24}){1,4}",
    "[a-z]{1,24}-[a-z]{1,24}",
    "[A-Za-z]{1,24}'[a-z]{1,2}",
    "v?\\d{1,6}(?:[.,]\\d{1,6}){0,2}(?:ms|s|m|h|kb|mb|gb|%)?",
    "[-–—…|→]{1,3}",
    "<(?:value|secret|url|email|path|file|redacted)>",
  ].join("|")})$`,
);
const CREDENTIAL_KEY =
  /(?:^|[_-])(?:token|secret|password|passwd|passphrase|pwd|otp|key|apikey|credentials?|auth|authorization|cookie)$/i;
/** HTTP spelling only: lowercase "basic" is an everyday word. */
const AUTH_SCHEME = /^(?:[Bb]earer|Basic)$/;
/** The word after these names something the user chose: a branch, host or project. */
const NAMING_WORD =
  /^(?:named|branch|host|hostname|user|username|remote|repository|repo|project|feature|enotfound|eai_again)$/i;
/** Letters-only hex such as `deadbeef`: a hash, not a word. */
const HEX_WORD = /^(?:[a-f]{7,}|[A-F]{7,})$/;
const SEPARATOR = /^[-–—…|→]+$/;
const OPENERS = new Set(["(", "[", "{"]);
const CLOSERS = new Set([")", "]", "}", ",", ".", ";", ":", "!", "?", "=", "'"]);

function placeholder(core: string): string {
  if (core.includes("://")) return "<url>";
  if (/^[^@]+@(?:[^@.]+\.)+[^@.]+$/.test(core)) return "<email>";
  if (core.startsWith("~") || /[\\/]/.test(core)) return "<path>";
  if (/^[\w-]+(?:\.[\w-]+)*\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(core)) return "<file>";
  return "<redacted>";
}

function redactTokens(tokens: string[]): string[] {
  const output: string[] = [];
  let follows: "<secret>" | "<value>" | null = null;
  for (const token of tokens) {
    let start = 0;
    let end = token.length;
    while (start < end && OPENERS.has(token[start])) start += 1;
    while (end > start && CLOSERS.has(token[end - 1])) end -= 1;
    const core = token.slice(start, end);
    // Punctuation between a key and its value must not reset what follows.
    if (core === "" || SEPARATOR.test(core)) {
      output.push(token);
      continue;
    }
    const word = follows ?? (KEPT.test(core) && !HEX_WORD.test(core) ? core : placeholder(core));
    const tail = token.slice(end);
    follows =
      (CREDENTIAL_KEY.test(core) && /[:=]/.test(tail)) || AUTH_SCHEME.test(core)
        ? "<secret>"
        : NAMING_WORD.test(core)
          ? "<value>"
          : null;
    const next = token.slice(0, start) + word + tail;
    // Runs of one placeholder say nothing more than the first.
    if (!word.startsWith("<") || next !== output.at(-1)) output.push(next);
  }
  return output;
}

/**
 * Keeps the wording of an error message and nothing that may identify a user,
 * a machine or a credential. An allowlist, not a blocklist: prose words, single
 * style identifiers and numbers stay; quoted values become `<value>`, and every
 * other token becomes `<url>`, `<email>`, `<path>`, `<file>` or `<redacted>`.
 * Single words are kept, so a one-word name can still survive. Linear in the
 * input, which is cut at a word boundary before any matching.
 */
export function redactDiagnosticMessage(text: string): string {
  const flat = text.slice(0, SCAN_LIMIT + 1).replace(/[\p{Cc}\s]+/gu, " ");
  // A cut word may be the head of a token the allowlist would have rejected.
  const scanned = text.length > SCAN_LIMIT ? flat.slice(0, flat.lastIndexOf(" ") + 1) : flat;
  const unquoted = scanned
    .replace(ERROR_TYPE, " type: $1 ")
    .replace(QUOTED, "<value>")
    .replace(UNCLOSED_QUOTE, "<value>")
    .replace(/\s+([:=])(?=\s|$)/g, "$1");
  const redacted = redactTokens(unquoted.split(" ").filter(Boolean)).join(" ") || "<redacted>";
  if (redacted.length <= MESSAGE_LIMIT) return redacted;
  // Cut between tokens so a placeholder is never half-printed.
  const cut = redacted.slice(0, MESSAGE_LIMIT - 1);
  return `${cut.slice(0, cut.lastIndexOf(" ") + 1 || cut.length).trimEnd()}…`;
}

function errorDetail(payload: unknown): DiagnosticEvent["detail"] {
  const parsed = parseErrorPayload(payload);
  if (!parsed) return {};
  const { code, message } = parsed;
  return {
    ...(code !== undefined ? { code: ERROR_CODE.test(code) ? code : "other" } : {}),
    ...(message?.trim() ? { message: redactDiagnosticMessage(message) } : {}),
  };
}

/** Envelope type for every frame, plus a bounded code and redacted message for errors. */
export function streamDiagnosticDetail(envelope: WsEnvelope): DiagnosticEvent["detail"] {
  const domain = /^[a-z_]{1,40}$/.test(envelope.domain) ? envelope.domain : "other";
  const action = /^[a-z_.]{1,80}$/.test(envelope.action) ? envelope.action : "other";
  return ERROR_ACTION.test(action)
    ? { domain, action, ...errorDetail(envelope.payload) }
    : { domain, action };
}
