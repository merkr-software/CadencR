import { useMemo, useState } from "react";
import { keepPreviousData } from "@tanstack/react-query";
import { useFileSearch } from "@/api/generated";
import type { PickerPhase } from "@/components/composer/picker/usePicker";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { apiErrorMessage, retryUnlessSearchRootUnreadable } from "@/lib/api-errors";
import { foldText, queryTokens, scoreFields } from "@/lib/command-palette/palette-score";
import type { FileSearchGaps } from "@/lib/file-search-notes";
import { useUiTranslation } from "@/lib/i18n/ui";

const DEBOUNCE_MS = 150;

interface UseFileMentionParams {
  projectId: number | undefined;
  featureId: number | undefined;
  /** What follows `@`; null while no file is being mentioned. */
  query: string | null;
  /** Someone waits for the answer: skip the debounce. */
  urgent: boolean;
}

export interface MentionItem {
  /** Directories end with a slash, so the mention reads as a folder. */
  path: string;
  isDir: boolean;
  /** Indexes of the matched characters in `path`. */
  positions: readonly number[];
}

interface FileMention {
  isOpen: boolean;
  /** `ready` only when `items` answer `query`; under `pending` they are older. */
  phase: PickerPhase;
  items: readonly MentionItem[];
  /** The query names the first item, rather than being scattered over its path. */
  namesFirst: boolean;
  error: string | null;
  /** What the search couldn't cover. */
  gaps: FileSearchGaps | undefined;
}

const NO_ITEMS: readonly MentionItem[] = [];

/**
 * The search is fuzzy: "the @nobody" finds some path holding those letters in
 * order. An entry is what the query names when each of its parts is in the path
 * as written, with or without the separators, as initials, or as abbreviations
 * of its words.
 */
export function namesFile(path: string, query: string): boolean {
  const words = pathWords(path);
  return queryTokens(query.replaceAll("/", " ")).every(
    (token) =>
      scoreFields([token], [{ text: path, weight: 1 }]) !== null ||
      words.join("").includes(token) ||
      abbreviates(token, words),
  );
}

function pathWords(path: string): string[] {
  return foldText(path.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2"))
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Shorter, letters found here and there would pass for an abbreviation. */
const ABBREVIATION_MIN_LENGTH = 3;

/** Whether `letters` is abbreviated words in order: `srvmain` for `server/main`. */
function abbreviates(letters: string, words: readonly string[]): boolean {
  const read = new Set([0]);
  for (const word of words) {
    for (const start of [...read]) {
      let end = start;
      for (const letter of word) {
        if (letter === letters[end]) end++;
        else if (end === start) break;
        if (end - start >= ABBREVIATION_MIN_LENGTH) read.add(end);
      }
    }
  }
  return read.has(letters.length);
}

/**
 * The files `@query` finds, from the service's fuzzy search (the file picker's),
 * so a file created a moment ago is always reachable.
 */
export function useFileMention({
  projectId,
  featureId,
  query,
  urgent,
}: UseFileMentionParams): FileMention {
  const { t } = useUiTranslation();
  const isOpen = query !== null && projectId != null;
  const text = query ?? "";
  const searched = useDebouncedValue(text, urgent ? 0 : DEBOUNCE_MS);
  const search = useFileSearch(
    {
      project_id: projectId ?? 0,
      feature_id: featureId,
      query: searched || undefined,
      include_dirs: true,
    },
    {
      query: {
        enabled: isOpen,
        placeholderData: keepPreviousData,
        retry: retryUnlessSearchRootUnreadable,
      },
    },
  );
  const answered = search.data !== undefined && !search.isPlaceholderData;
  const failure = useSettledError(isOpen, search.error, !search.isFetching || answered);
  const pending =
    searched !== text || (search.isFetching && !answered) || (!answered && !search.error);

  return useMemo(() => {
    // Under a failure, nothing to pick: a failed query keeps its last data,
    // whose paths point into a folder the search can no longer read.
    const files = isOpen && !failure ? (search.data?.files ?? []) : [];
    const items =
      files.length === 0
        ? NO_ITEMS
        : files.map((file) => ({
            path: file.is_dir ? `${file.path}/` : file.path,
            isDir: file.is_dir,
            positions: file.positions,
          }));
    return {
      isOpen,
      phase: pending ? "pending" : failure ? "failed" : "ready",
      items,
      namesFirst: items[0] !== undefined && namesFile(items[0].path, text),
      error: failure
        ? apiErrorMessage(failure, t("palette.errors.files", "File search failed"))
        : null,
      gaps: isOpen ? search.data : undefined,
    };
  }, [failure, isOpen, pending, search.data, t, text]);
}

/**
 * Why the last request that settled failed, if it did, until the next one
 * settles: dropping it while a new query is in flight would take the alert away
 * only to announce it again.
 */
function useSettledError(isOpen: boolean, error: unknown, settled: boolean): unknown {
  const [shown, setShown] = useState<unknown>(null);
  const next = !isOpen ? null : settled ? (error ?? null) : shown;
  if (next !== shown) setShown(next);
  return next;
}
