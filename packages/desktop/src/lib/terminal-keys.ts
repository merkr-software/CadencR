/**
 * Keys the mobile terminal key bar presses for a phone soft keyboard that lacks
 * them, as `KeyboardEvent.key` names. The renderer encodes them like a real
 * keystroke, so arrows follow the terminal's application cursor mode.
 */
export type TerminalKey = "Escape" | "Tab" | "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

/**
 * Convert a single printable character into its Ctrl-modified control byte
 * (e.g. "c" -> "\x03", the SIGINT that kills a running process). Returns null
 * when the character has no control form, so callers can send it verbatim.
 */
export function toControlChar(ch: string): string | null {
  if (ch.length !== 1) return null;
  // @ A-Z [ \ ] ^ _  map to control codes 0x00–0x1f (char code minus 64).
  const code = ch.toUpperCase().charCodeAt(0);
  if (code >= 64 && code <= 95) return String.fromCharCode(code - 64);
  return null;
}
