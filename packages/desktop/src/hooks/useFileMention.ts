import {
  useState,
  useMemo,
  useCallback,
  type Dispatch,
  type KeyboardEvent,
  type SetStateAction,
} from "react";
import { keepPreviousData } from "@tanstack/react-query";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { useFileSearch, type FileSearchResponse } from "@/api/generated";
import { apiErrorMessage, retryUnlessSearchRootUnreadable } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";

interface FileMentionState {
  isOpen: boolean;
  query: string;
  selectedIndex: number;
  triggerIndex: number;
}

const INITIAL_STATE: FileMentionState = {
  isOpen: false,
  query: "",
  selectedIndex: 0,
  triggerIndex: -1,
};

const DEBOUNCE_MS = 150;

interface UseFileMentionParams {
  projectId: number | undefined;
  featureId: number | undefined;
}

interface MentionItem {
  path: string;
  isDir: boolean;
}

function useMentionChangeHandler(
  isOpen: boolean,
  close: () => void,
  setState: Dispatch<SetStateAction<FileMentionState>>,
): (newText: string, selectionStart: number) => void {
  return useCallback(
    (newText: string, selectionStart: number) => {
      const textBeforeCursor = newText.slice(0, selectionStart);
      const atIndex = textBeforeCursor.lastIndexOf("@");
      if (atIndex === -1 || (atIndex > 0 && !/\s/.test(newText[atIndex - 1]))) {
        if (isOpen) close();
        return;
      }

      const query = textBeforeCursor.slice(atIndex + 1);
      if (query.includes(" ")) {
        if (isOpen) close();
        return;
      }

      setState({ isOpen: true, query, selectedIndex: 0, triggerIndex: atIndex });
    },
    [close, isOpen, setState],
  );
}

type MentionKeyResult = { newText: string; newCursorPos: number } | true | false;

function useMentionKeyboard(
  isOpen: boolean,
  filteredItems: MentionItem[],
  confirm: (text: string) => Exclude<MentionKeyResult, boolean> | null,
  close: () => void,
  setState: Dispatch<SetStateAction<FileMentionState>>,
): (event: KeyboardEvent<HTMLTextAreaElement>, text: string) => MentionKeyResult {
  return useCallback(
    (event, text) => {
      if (!isOpen || filteredItems.length === 0) return false;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        setState((current) => ({
          ...current,
          selectedIndex:
            (current.selectedIndex + delta + filteredItems.length) % filteredItems.length,
        }));
        return true;
      }
      if (event.key === "Tab" || event.key === "Enter") {
        event.preventDefault();
        return confirm(text) ?? true;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        return true;
      }
      return false;
    },
    [close, confirm, filteredItems, isOpen, setState],
  );
}

interface MentionSearch {
  /** The latest answer, only while the menu is open. */
  data: FileSearchResponse | undefined;
  /** Why the last request that settled failed, if it did. */
  error: string | null;
}

/**
 * The menu's file search, run only while it is open. A failure stays from the
 * moment its request settles until the next one does: dropping it while a new
 * query is in flight would close the menu only to reopen it, announcing the
 * alert again. A query with its own cached answer (not the previous query's
 * placeholder) shows that answer's state at once, even while it refetches.
 */
function useMentionSearch(
  { projectId, featureId }: UseFileMentionParams,
  query: string,
  isOpen: boolean,
): MentionSearch {
  const { t } = useUiTranslation();
  const search = useFileSearch(
    {
      project_id: projectId ?? 0,
      feature_id: featureId,
      query: query || undefined,
      include_dirs: true,
    },
    {
      query: {
        enabled: isOpen && projectId != null,
        placeholderData: keepPreviousData,
        retry: retryUnlessSearchRootUnreadable,
      },
    },
  );
  const [shownError, setShownError] = useState<unknown>(null);
  const ownAnswer = search.data !== undefined && !search.isPlaceholderData;
  let settledError: unknown = shownError;
  if (!isOpen) settledError = null;
  else if (!search.isFetching || ownAnswer) settledError = search.error;
  if (settledError !== shownError) setShownError(settledError);
  return {
    data: isOpen ? search.data : undefined,
    error: settledError
      ? apiErrorMessage(settledError, t("palette.errors.files", "File search failed"))
      : null,
  };
}

export function useFileMention(params: UseFileMentionParams) {
  const [state, setState] = useState<FileMentionState>(INITIAL_STATE);

  // Source of truth is the backend fuzzy search (same as the file picker), so
  // freshly created files are always reachable — no stale client-side list.
  const debouncedQuery = useDebouncedValue(state.query, DEBOUNCE_MS);
  const { data, error } = useMentionSearch(params, debouncedQuery, state.isOpen);

  const filteredItems = useMemo<MentionItem[]>(() => {
    // Under a failure, nothing to pick: a failed query keeps its last data,
    // whose paths point into a folder the search can no longer read.
    if (!state.isOpen || error !== null) return [];
    // Directories carry a trailing slash so the inserted mention reads as a
    // folder (e.g. `@src/components/`).
    return (data?.files ?? []).map((f) => ({
      path: f.is_dir ? `${f.path}/` : f.path,
      isDir: f.is_dir,
    }));
  }, [state.isOpen, data, error]);

  const close = useCallback(() => {
    setState(INITIAL_STATE);
  }, []);

  const handleChange = useMentionChangeHandler(state.isOpen, close, setState);

  const confirm = useCallback(
    (text: string, selectedPath?: string): { newText: string; newCursorPos: number } | null => {
      if (!state.isOpen || filteredItems.length === 0) return null;
      const item = selectedPath
        ? filteredItems.find((i) => i.path === selectedPath)
        : filteredItems[state.selectedIndex];
      if (!item) return null;

      const before = text.slice(0, state.triggerIndex);
      const after = text.slice(state.triggerIndex + 1 + state.query.length);
      const insertion = `@${item.path}`;
      const newText = before + insertion + (after.startsWith(" ") ? after : " " + after);
      const newCursorPos = before.length + insertion.length + 1;

      close();
      return { newText, newCursorPos };
    },
    [state, filteredItems, close],
  );

  const handleKeyDown = useMentionKeyboard(state.isOpen, filteredItems, confirm, close, setState);

  return useMemo(
    () => ({
      isOpen: state.isOpen,
      query: state.query,
      selectedIndex: state.selectedIndex,
      filteredItems,
      error,
      /** What the search couldn't cover; undefined while closed. */
      gaps: data,
      handleChange,
      handleKeyDown,
      confirm,
      close,
    }),
    [close, confirm, data, error, filteredItems, handleChange, handleKeyDown, state],
  );
}
