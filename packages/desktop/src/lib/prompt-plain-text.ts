import {
  readPromptReferences,
  type PromptReferenceLabelOptions,
} from "@/components/prompt-editor/prompt-syntax";

/**
 * A prompt as a person reads it, for a `title` or an accessible name: each
 * file and conversation by its short name. Past `maxChars` it ends in "…",
 * never inside a reference unless it opens with it.
 */
export function promptPlainText(
  text: string,
  { currentProject, maxChars = Infinity }: PromptReferenceLabelOptions & { maxChars?: number } = {},
): string {
  let plain = "";
  let cursor = 0;
  for (const { reference, label, start, end, raw } of readPromptReferences(text, {
    currentProject,
  })) {
    plain += text.slice(cursor, start);
    const name = reference.kind === "command" ? raw : label;
    if (plain.length + name.length > maxChars)
      return clipped(plain.trim() ? plain : name, maxChars);
    plain += name;
    cursor = end;
  }
  plain += text.slice(cursor);
  return plain.length > maxChars ? clipped(plain, maxChars) : plain;
}

function clipped(text: string, maxChars: number): string {
  return `${text.slice(0, maxChars).trimEnd()}…`;
}
