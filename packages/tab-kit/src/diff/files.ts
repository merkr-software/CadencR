import {
  getFiletypeFromFileName,
  getSingularPatch,
  processFile,
  type FileDiffMetadata,
} from "@pierre/diffs";

import { parsePatch } from "./patch";
import { bundledLanguages } from "./shiki";

/** Languages close enough to one the kit carries. */
const NEAR: Record<string, keyof typeof bundledLanguages> = {
  fish: "zsh",
  jsonl: "json",
  jsx: "tsx",
  kts: "kotlin",
  "objective-cpp": "cpp",
  tfvars: "tf",
  xsl: "xml",
  yml: "yaml",
};

function languageOf(path: string): FileDiffMetadata["lang"] {
  const known = getFiletypeFromFileName(path);
  const name = NEAR[known] ?? known;
  return Object.hasOwn(bundledLanguages, name) ? (name as FileDiffMetadata["lang"]) : "text";
}

/** A forge gives a file's hunks without naming the file. */
const named = (path: string, patch: string): string =>
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${patch.slice(Math.max(0, patch.search(/^@@ /m))).replace(/\n?$/, "\n")}`;

/** The file with only the lines its patch shows. */
export const patchedFile = (path: string, patch: string): FileDiffMetadata => ({
  ...getSingularPatch(named(path, patch)),
  lang: languageOf(path),
});

/**
 * The file with all its lines, from what it became: what it was is the same
 * text with the patch undone. `null` when the patch is about another text.
 */
export function wholeFile(path: string, patch: string, text: string): FileDiffMetadata | null {
  const next = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const old: string[] = [];
  let at = 0;
  for (const { newStart, lines } of parsePatch(patch)) {
    // A hunk that leaves nothing names the line before it.
    const start = lines.some((line) => line.new !== null) ? newStart - 1 : newStart;
    old.push(...next.slice(at, start));
    at = start;
    for (const line of lines) {
      if (line.kind === "del") {
        old.push(`${line.text}\n`);
        continue;
      }
      const now = next[at++];
      if (now?.replace(/\r?\n$/, "") !== line.text) return null;
      if (line.kind === "context") old.push(now);
    }
  }
  old.push(...next.slice(at));
  const read = processFile(named(path, patch), {
    oldFile: { name: path, contents: old.join("") },
    newFile: { name: path, contents: text },
  });
  return read ? { ...read, lang: languageOf(path) } : null;
}
