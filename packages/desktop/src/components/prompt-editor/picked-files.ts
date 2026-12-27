import {
  parsePromptReferences,
  serializePromptReference,
  type FileReference,
  type PromptReferenceMatch,
} from "./prompt-syntax";

/**
 * Files chosen in the `@` picker whose name the prompt grammar does not take for
 * a file (`@scripts/run`), by the text they send. Text alone cannot tell them
 * from prose, so cutting, pasting or recalling one would lose its token without
 * this. Lives as long as the window: after a reload they are plain text.
 */
const pickedFiles = new Map<string, FileReference>();

/** Remembers a picked file if its text would not be read back as that file. */
export function rememberPickedFile(reference: FileReference): void {
  const raw = serializePromptReference(reference);
  const [match] = parsePromptReferences(raw);
  if (match?.raw !== raw) pickedFiles.set(raw, reference);
}

const BLANK = /\s/;
const AFTER_FILE = /[\s,;:!?)]/;

function isWholeWord(text: string, start: number, end: number): boolean {
  const startsWord = start === 0 || BLANK.test(text[start - 1]);
  return startsWord && (end === text.length || AFTER_FILE.test(text[end]));
}

/** `matches` of `text`, plus the remembered files it names. */
export function withPickedFiles(
  text: string,
  matches: PromptReferenceMatch[],
): PromptReferenceMatch[] {
  if (pickedFiles.size === 0 || !text.includes("@")) return matches;
  const picked: PromptReferenceMatch[] = [];
  for (const [raw, reference] of pickedFiles) {
    let start = text.indexOf(raw);
    for (; start !== -1; start = text.indexOf(raw, start + raw.length)) {
      const end = start + raw.length;
      if (isWholeWord(text, start, end)) picked.push({ reference, start, end, raw });
    }
  }
  if (picked.length === 0) return matches;
  const others = matches.filter(
    (match) => !picked.some(({ start, end }) => match.start < end && start < match.end),
  );
  return [...others, ...picked].toSorted((a, b) => a.start - b.start);
}
