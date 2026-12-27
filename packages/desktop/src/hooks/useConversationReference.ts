import { useMemo, useState } from "react";
import { keepPreviousData } from "@tanstack/react-query";
import {
  useListConversationReferences,
  type ConversationReferenceCandidate,
} from "@/api/generated";
import type { PickerPhase } from "@/components/composer/picker/usePicker";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";

export type ConversationReferenceItem = ConversationReferenceCandidate;

const DEBOUNCE_MS = 150;
const NO_ITEMS: readonly ConversationReferenceItem[] = [];

interface UseConversationReferenceParams {
  currentFeatureId: number | undefined;
  /** The workspace MCP is on: without it an agent can't read a reference. */
  enabled: boolean;
  /** What follows `@@` and where it stands; null while nothing is referenced. */
  trigger: { id: string; query: string } | null;
  /** Someone waits for the answer: skip the debounce. */
  urgent: boolean;
  /** A key already waited for this answer: show it even when it is empty. */
  explain: boolean;
}

interface ConversationReferences {
  isOpen: boolean;
  /** `ready` only when `items` answer the query; under `pending` they are older. */
  phase: PickerPhase;
  items: readonly ConversationReferenceItem[];
  error: unknown;
}

/** A query nothing matched: neither does anything that continues it. */
interface DeadEnd {
  id: string;
  query: string;
}

function continuesDeadEnd(
  deadEnd: DeadEnd | null,
  trigger: UseConversationReferenceParams["trigger"],
  typed: string,
): deadEnd is DeadEnd {
  return deadEnd !== null && deadEnd.id === trigger?.id && typed.startsWith(deadEnd.query);
}

/** The service's search, its answer and its failure only counting once they are `query`'s. */
function useReferenceSearch(params: {
  currentFeatureId: number | undefined;
  enabled: boolean;
  query: string;
  urgent: boolean;
}) {
  const { currentFeatureId, enabled, query, urgent } = params;
  const searched = useDebouncedValue(query, urgent ? 0 : DEBOUNCE_MS);
  const search = useListConversationReferences(
    {
      current_feature_id: currentFeatureId ?? 0,
      query: searched || undefined,
      limit: 20,
    },
    { query: { enabled, placeholderData: keepPreviousData } },
  );
  const isCurrent = searched === query;
  return {
    found: search.data,
    answered: isCurrent && !!search.data && !search.isPlaceholderData,
    failed: isCurrent && !search.isFetching && search.isError,
    error: search.error,
  };
}

/**
 * The conversations `@@query` finds. Titles hold spaces, so the query may too;
 * once it does and nothing matches, the text is a sentence, not a reference,
 * and the picker closes for as long as that sentence goes on.
 */
export function useConversationReference({
  currentFeatureId,
  enabled,
  trigger,
  urgent,
  explain,
}: UseConversationReferenceParams): ConversationReferences {
  const [deadEnd, setDeadEnd] = useState<DeadEnd | null>(null);
  const written = trigger?.query ?? "";
  const typed = written.trim();
  const isDead = continuesDeadEnd(deadEnd, trigger, typed);
  const query = isDead ? deadEnd.query : typed;
  const isActive = trigger !== null && currentFeatureId != null;
  const search = useReferenceSearch({
    currentFeatureId,
    enabled: isActive && enabled,
    query,
    urgent,
  });
  const failed = !enabled || (!isDead && search.failed);
  const ready = isDead || search.answered;
  const found = isDead || !enabled ? undefined : search.found;

  if (isActive && !isDead && search.answered && query !== "" && found?.length === 0) {
    setDeadEnd({ id: trigger.id, query });
  }

  const isSentence = /\s/.test(written);
  const hasNothing = failed || (ready && !found?.length);
  const isOpen = isActive && !(isSentence && hasNothing && !explain);

  return useMemo(
    () => ({
      isOpen,
      phase: failed ? "failed" : ready ? "ready" : "pending",
      items: (isOpen && !failed && found) || NO_ITEMS,
      error: failed && enabled ? search.error : null,
    }),
    [enabled, failed, found, isOpen, ready, search.error],
  );
}
