import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "../..");

function sources(folder: string): string[] {
  return readdirSync(path.join(SRC, folder))
    .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
    .map((name) => path.join(folder, name));
}

/** Everything drawn in, or acting on, the transcript. */
const TRANSCRIPT_MODULES = [
  ...sources("components/transcript-list"),
  ...sources("components/agent-session"),
  "components/AgentStream.tsx",
  "components/SessionReplyBody.tsx",
  "hooks/useConversationSearch.ts",
  "lib/conversation-search/highlight.ts",
];

/** `ViewHold` writes the offset; `TranscriptScroll` starts the browser's own smooth scrolls. */
const OWNERS = new Set([
  "components/transcript-list/view-hold.ts",
  "components/transcript-list/transcript-scroll.ts",
]);

/** Raw ways to move a scroller. `transcript.scrollBy` is the owner's. */
const RAW_WRITES: ReadonlyArray<[string, RegExp]> = [
  ["scrollTop assignment", /\.scrollTop\s*(?:[-+]?=)(?!=)/],
  ["scrollTo call", /\.scrollTo\(/],
  ["scrollBy call", /(?<!transcript\??)\.scrollBy\(/],
];

function codeOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

describe("transcript scroll writes", () => {
  it("all go through TranscriptScroll, which knows when the offset is the reader's", () => {
    const offenders: string[] = [];
    for (const file of TRANSCRIPT_MODULES) {
      if (OWNERS.has(file)) continue;
      const code = codeOnly(readFileSync(path.join(SRC, file), "utf8"));
      for (const [label, pattern] of RAW_WRITES) {
        if (pattern.test(code)) offenders.push(`${file}: ${label}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
