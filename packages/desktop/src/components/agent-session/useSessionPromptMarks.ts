import { translateUi } from "@/lib/i18n/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useListSessionPrompts } from "@/api/generated";
import type { DisplayItem, HistoryGap } from "@/types/agent-stream";
import { toastError } from "@/lib/api-errors";
import {
  collectLoadedMarks,
  mergeMarks,
  promptListDrift,
  reuseMarksIfEqual,
  type UserMessageMark,
} from "@/lib/agent-message-navigator";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { useSettledWorkspaceActive } from "@/components/workspace-pool/workspace-activity";
import { useAgentSessionContext } from "./agent-session-context";

export interface SessionPromptMarksState {
  marks: UserMessageMark[];
  /** True when the session has unloaded older history on the server. */
  hasMoreHistory: boolean;
  /** True while the full server prompt list is being fetched. */
  isLoadingPrompts: boolean;
  /** True once the full server prompt list has settled for this session. */
  hasServerPrompts: boolean;
  /** Tries the full prompt list again if it could not be loaded (rail interaction, ⌥↑ / ⌥↓). */
  retryPrompts: () => void;
}

const NO_GAPS: readonly HistoryGap[] = [];

/**
 * Prompts of the session for the navigator rail.
 *
 * Starts from the prompts in the loaded transcript window, and fetches the full
 * prompt index as soon as the conversation is on screen with history left to
 * load: the rail maps the whole conversation from the start, not what was
 * scrolled through so far (a turn of tool calls fills the window by itself, and
 * a phone has no hover to ask for the rest). A conversation loaded whole asks
 * for nothing. Once fetched, it is refetched only when the transcript proves it
 * stale (a prompt persisted after the fetch, or one a rewind removed), once per
 * distinct drift.
 */
export function useSessionPromptMarks(items: readonly DisplayItem[]): SessionPromptMarksState {
  const { wsSessionId } = useAgentSessionContext();
  const sessionDbId = useWsSessionStore((s) =>
    wsSessionId ? s.sessions[wsSessionId]?.sessionDbId : undefined,
  );
  const historyGaps = useWsSessionStore((s) =>
    wsSessionId ? (s.sessions[wsSessionId]?.historyGaps ?? NO_GAPS) : NO_GAPS,
  );
  const hasMoreHistory = historyGaps.length > 0;
  // Kept once the gaps are filled: the list still orders and names the prompts.
  const [wantedSessionId, setWantedSessionId] = useState<number | null>(null);
  const shown = useSettledWorkspaceActive();
  if (shown && hasMoreHistory && sessionDbId != null && wantedSessionId !== sessionDbId) {
    setWantedSessionId(sessionDbId);
  }
  const wanted = sessionDbId != null && wantedSessionId === sessionDbId;

  const query = useListSessionPrompts(sessionDbId ?? 0, {
    query: { enabled: wanted, staleTime: Infinity },
  });
  const prompts = query.data?.prompts;
  const { refetch, isError, error } = query;

  const retryPrompts = useCallback((): void => {
    if (isError) void refetch();
  }, [isError, refetch]);

  useEffect(() => {
    if (isError)
      toastError(
        error,
        translateUi(
          "conversation.stream.useSessionPromptMarks.couldNotLoadYourMessageList",
          "Could not load your message list",
        ),
      );
  }, [isError, error]);

  // Stabilized here, at the source: `items` changes on every streaming delta,
  // and a stable `loaded` lets the drift check and the merge below skip it.
  const previousLoadedRef = useRef<UserMessageMark[]>([]);
  const loaded = useMemo(() => {
    const next = reuseMarksIfEqual(previousLoadedRef.current, collectLoadedMarks(items));
    previousLoadedRef.current = next;
    return next;
  }, [items]);
  const drift = useMemo(
    () => (wanted ? promptListDrift(prompts, loaded, historyGaps) : null),
    [wanted, prompts, loaded, historyGaps],
  );
  const lastDriftRef = useRef<string | null>(null);
  useEffect(() => {
    if (drift === null || drift === lastDriftRef.current) return;
    lastDriftRef.current = drift;
    void refetch();
  }, [drift, refetch]);

  const marks = useMemo(() => mergeMarks(prompts, loaded), [prompts, loaded]);
  const isLoadingPrompts = wanted && Boolean(query.isFetching) && prompts === undefined;
  const hasServerPrompts = prompts !== undefined;

  return useMemo(
    () => ({
      marks,
      hasMoreHistory,
      isLoadingPrompts,
      hasServerPrompts,
      retryPrompts,
    }),
    [marks, hasMoreHistory, isLoadingPrompts, hasServerPrompts, retryPrompts],
  );
}
