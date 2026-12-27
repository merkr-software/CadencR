import type { PromptReference } from "./prompt-syntax";

/**
 * In lowercase letters: what the narrowest composer, a phone's, has room for.
 * A token never breaks across lines, and the draft cannot clip it with CSS.
 */
const MAX_LABEL_WIDTH = 32;

function characterWidth(character: string): number {
  // CJK and emoji take twice the room of a Latin letter.
  if (character >= "\u1100") return 2;
  return /[A-Zmw_@]/.test(character) ? 1.3 : 1;
}

/** As many characters as fit from the start of `characters`, or all of them. */
function fitting(characters: string[]): string[] {
  let width = 0;
  const end = characters.findIndex((character) => {
    width += characterWidth(character);
    return width > MAX_LABEL_WIDTH;
  });
  return end === -1 ? characters : characters.slice(0, end - 1);
}

/** A file keeps its end, where its name and line are; the rest keep their start. */
export function shortReferenceLabel(label: string, { kind }: PromptReference): string {
  const characters = [...label];
  const kept = fitting(kind === "file" ? characters.toReversed() : characters);
  if (kept.length === characters.length) return label;
  return kind === "file" ? `…${kept.toReversed().join("")}` : `${kept.join("").trimEnd()}…`;
}
