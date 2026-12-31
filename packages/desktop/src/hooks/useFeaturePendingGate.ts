import { translateUi, useUiTranslation } from "@/lib/i18n/ui";
import { useMemo } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { FeatureGateDecision, FeaturePendingGateResponse } from "@/api/generated";
import { featureGateTransport, useRowPendingRequestId } from "@/hooks/feature-gate-transport";
import { apiErrorMessage, UNTIL_ANSWERED } from "@/lib/api-errors";
import { queryClient } from "@/lib/queryClient";
import { useSidebarSample, type SidebarSampleData } from "@/lib/sidebar-sample-context";
import { toast } from "@/lib/toast";

interface UseFeaturePendingGateOptions {
  featureId: number;
  /** Fetch only when shown: the open popover or the row's request line. */
  enabled: boolean;
}

interface UseFeaturePendingGateResult {
  gate: FeaturePendingGateResponse | undefined;
  /**
   * The session waits on a request no gate answers: the agent asked through
   * an interactive UI (`project_ask_ui`), answered in the conversation only.
   */
  conversationOnly: boolean;
  isLoading: boolean;
  isError: boolean;
  errorMessage: string | null;
  isSubmitting: boolean;
  respond: (decision: FeatureGateDecision) => void;
}

export function useFeaturePendingGate({
  featureId,
  enabled,
}: UseFeaturePendingGateOptions): UseFeaturePendingGateResult {
  // Include the live request id so a question→question transition (stacked /
  // sequential gates) cannot keep serving the previous gate's cached payload.
  // Another machine's row reads and answers its gate on that machine.
  const liveRequestId = useRowPendingRequestId(featureId);
  const sample = useSidebarSample();
  const transport = featureGateTransport(featureId);

  const query = useQuery({
    queryKey: [...transport.keyPrefix, liveRequestId ?? ""],
    queryFn: ({ signal }) => transport.fetch(signal),
    enabled: enabled && sample === null && transport.available,
    ...UNTIL_ANSWERED,
    // A request id names one immutable request: rows remounting (scroll,
    // expand) reuse its payload. Without an id, or while no gate is open yet
    // (a restart clears it until the resumed turn raises it again), always
    // ask again.
    staleTime: ({ state }) => (liveRequestId && state.data ? Infinity : 0),
    // Pending gates are driven by WS status; window focus refetch is wasteful.
    refetchOnWindowFocus: false,
    // Drop unused payloads quickly — request ids rotate often.
    gcTime: 30_000,
  });

  const mutation = useMutation({
    mutationFn: (decision: FeatureGateDecision) => {
      const requestId = query.data?.request_id;
      if (!requestId) {
        return Promise.reject(
          new Error(translateUi("sidebar.gate.noGate", "No pending gate to answer")),
        );
      }
      if (liveRequestId && requestId !== liveRequestId) {
        return Promise.reject(
          new Error(
            translateUi("sidebar.gate.changedGate", "Pending gate changed — refresh and try again"),
          ),
        );
      }
      return transport.respond({ request_id: requestId, decision });
    },
    onError: (error: unknown) => {
      toast.error(
        apiErrorMessage(
          error,
          translateUi("sidebar.gate.answerFailed", "Could not answer pending request"),
        ),
        { scope: { featureId } },
      );
    },
    onSuccess: async (response) => {
      for (const [index, warning] of (response.warnings ?? []).entries()) {
        toast.warning(warning, {
          scope: { featureId },
          id: `pending-gate-warning:${featureId}:${response.request_id}:${index}`,
        });
      }
      await queryClient.invalidateQueries({ queryKey: transport.keyPrefix });
    },
  });

  const { t } = useUiTranslation();
  const respond = mutation.mutate;
  const isSubmitting = mutation.isPending;
  const data = query.data ?? undefined;
  const gate =
    data && (liveRequestId == null || data.request_id === liveRequestId) ? data : undefined;

  const conversationOnly = liveRequestId != null && query.data === null;
  const live = useMemo(
    () => ({
      gate,
      conversationOnly,
      isLoading: query.isLoading,
      isError: query.isError && gate == null,
      errorMessage:
        query.isError && gate == null
          ? apiErrorMessage(
              query.error,
              t("sidebar.gate.loadFailed", "Could not load pending request"),
            )
          : null,
      isSubmitting,
      respond,
    }),
    [conversationOnly, gate, isSubmitting, query.error, query.isError, query.isLoading, respond, t],
  );
  const sampled = useMemo(() => sample && sampleGate(sample, featureId), [sample, featureId]);
  return sampled ?? live;
}

/** A display options preview sample: its request is local, answering it sends nothing. */
function sampleGate(sample: SidebarSampleData, featureId: number): UseFeaturePendingGateResult {
  return {
    gate: sample.gates.get(featureId),
    conversationOnly: false,
    isLoading: false,
    isError: false,
    errorMessage: null,
    isSubmitting: false,
    respond: () => sample.respond(featureId),
  };
}
